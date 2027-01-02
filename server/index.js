import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { finishedRecord, freshTable, reduce, viewFor } from "./table.mjs";
import { applyStory, ensureStory, storyView } from "./story.mjs";
import { loadBriefing } from "./briefing.mjs";
import { sql } from "./db.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
const MAX_GAMES = 300;
const MAX_CHATS = 500;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const JOIN_FAIL = "That room could not be joined.";
const WS_MAX_PAYLOAD = 16 * 1024;
const NAME_OK = /^[\p{L}\p{N}][\p{L}\p{N} .'-]{0,23}$/u;
const DEFAULT_APP_ORIGINS = [
  "https://ashes-of-lumination.apps.grok.bot",
  "https://ashes-of-lumination.onrender.com",
];

function dict(value) {
  const out = Object.create(null);
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) out[key] = item;
  }
  return out;
}

function clientKey(req) {
  return String(req.socket?.remoteAddress || "unknown");
}

function snapshot(db) {
  const copy = { games: {}, history: db.history || [] };
  for (const [code, game] of Object.entries(db.games)) {
    copy.games[code] = {
      code: game.code,
      gmToken: game.gmToken,
      gmName: game.gmName,
      seats: game.seats || {},
      chats: game.chats || [],
      statements: game.statements || [],
      seq: game.seq || 1,
      story: game.story || null,
      lastActive: game.lastActive || Date.now(),
      engine: game.engine,
    };
  }
  return copy;
}

async function load() {
  const rows = await sql("select payload from companion_state where id = $1", ["main"]);
  const data = rows[0]?.payload;
  const parsed = typeof data === "string" ? JSON.parse(data) : data;
  const games = dict(parsed?.games);
  for (const game of Object.values(games)) {
    if (game && typeof game === "object") {
      game.seats = dict(game.seats);
      if (!game.lastActive) game.lastActive = Date.now();
    }
  }
  return { games, history: parsed?.history || [] };
}

async function save(db) {
  const copy = snapshot(db);
  await sql(
    `insert into companion_state (id, payload) values ($1, $2::jsonb)
     on conflict (id) do update set payload = excluded.payload`,
    ["main", JSON.stringify(copy)],
  );
}

function makeCode(db) {
  let next = "";
  do {
    next = "";
    const bytes = randomBytes(CODE_LENGTH);
    for (const b of bytes) next += ALPHABET[b % ALPHABET.length];
  } while (db.games[next]);
  return next;
}

function normalizeCode(value) {
  return String(value || "").trim().toUpperCase();
}

function findGame(db, code) {
  const key = normalizeCode(code);
  if (!key || !Object.hasOwn(db.games, key)) return null;
  return db.games[key];
}

function makeToken() {
  return randomBytes(24).toString("hex");
}

function cleanPlayerName(value) {
  const clean = String(value || "").trim().slice(0, 24);
  if (!clean || !NAME_OK.test(clean)) return "";
  return clean;
}

function idleLimitMs() {
  const raw = Number(process.env.IDLE_ROOM_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 6 * 60 * 60 * 1000;
}

function configuredOrigins() {
  const raw = String(process.env.ALLOWED_ORIGINS || "").trim();
  if (!raw) return DEFAULT_APP_ORIGINS;
  const origins = [];
  for (const item of raw.split(",").map((part) => part.trim()).filter(Boolean)) {
    try {
      const parsed = new URL(item);
      if ((parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.origin === item.replace(/\/$/, "")) origins.push(parsed.origin);
      else console.warn("ALLOWED_ORIGINS ignored a malformed origin: " + item);
    } catch {
      console.warn("ALLOWED_ORIGINS ignored a malformed origin: " + item);
    }
  }
  if (!origins.length) {
    console.warn("ALLOWED_ORIGINS is malformed. Using the default WebSocket origin allowlist.");
    return DEFAULT_APP_ORIGINS;
  }
  return origins;
}

function originAllowed(req, production) {
  const origin = String(req.headers.origin || "").trim();
  if (!origin) return !production;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (configuredOrigins().includes(parsed.origin)) return true;
  if (production) return false;
  const host = parsed.hostname.toLowerCase();
  return (host === "localhost" || host === "127.0.0.1") && (parsed.protocol === "http:" || parsed.protocol === "https:");
}

function touch(game) {
  game.lastActive = Date.now();
}

function send(res, status, body, type = "application/json") {
  const payload = type === "application/json" ? JSON.stringify(body) : body;
  res.writeHead(status, {
    "content-type": type === "application/json" ? "application/json; charset=utf-8" : type,
    "cache-control": "no-store",
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => {
      chunks.push(chunk);
      if (chunks.reduce((n, c) => n + c.length, 0) > 1_000_000) reject(new Error("That request is too large."));
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("The request body was not JSON."));
      }
    });
    req.on("error", reject);
  });
}

export async function start(port = 0, options = {}) {
  const production = typeof options.production === "boolean" ? options.production : process.env.NODE_ENV === "production";
  configuredOrigins();
  const db = await load();
  db.games = dict(db.games);
  const sockets = new Map();
  const hits = new Map();

  async function persist() {
    await save(db);
  }

  function allow(key, limit, windowMs = RATE_WINDOW_MS) {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((stamp) => now - stamp < windowMs);
    if (recent.length >= limit) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    return true;
  }

  function findToken(token) {
    if (!token || typeof token !== "string") return null;
    for (const game of Object.values(db.games)) {
      if (game.gmToken === token) return { game, viewer: { kind: "gm" } };
      if (!game.seats || !Object.hasOwn(game.seats, token)) continue;
      const name = game.seats[token];
      if (typeof name !== "string" || !name) continue;
      const player = game.engine.players.find((p) => p.name === name);
      return { game, viewer: { kind: "player", playerId: player?.id || "", name } };
    }
    return null;
  }

  function presenceFor(game) {
    const online = new Set();
    for (const client of sockets.get(game.code) || []) {
      if (client.ws.readyState !== 1) continue;
      const session = findToken(client.token);
      if (session?.viewer.kind === "player" && session.viewer.name) online.add(session.viewer.name);
    }
    const names = game.engine.dealt ? game.engine.players.map((p) => p.name) : (game.engine.setupNames || []);
    return names.map((name) => ({ name, connected: online.has(name) }));
  }

  function present(game, viewer) {
    const view = viewFor(game.engine, viewer, { code: game.code, chats: game.chats || [], statements: game.statements || [] });
    const story = storyView(game, viewer);
    if (viewer.kind === "gm") {
      view.presence = presenceFor(game);
      view.history = (db.history || []).filter((row) => row.gmToken === game.gmToken).map(({ gmToken, ...rest }) => rest);
      view.story = story.story;
    } else {
      view.storyLock = story.storyLock;
    }
    return view;
  }

  function seatToken(game, name) {
    const clean = cleanPlayerName(name);
    if (!clean) throw new Error(JOIN_FAIL);
    const knownPlayer = (game.engine.players || []).find((p) => p.name.toLowerCase() === clean.toLowerCase());
    const knownSetup = (game.engine.setupNames || []).find((n) => n.toLowerCase() === clean.toLowerCase());
    if (knownPlayer || knownSetup) {
      const canonical = knownPlayer?.name || knownSetup;
      const existing = Object.entries(game.seats || {}).find(([, seat]) => seat.toLowerCase() === canonical.toLowerCase());
      if (existing) throw new Error(JOIN_FAIL);
      const token = makeToken();
      game.seats[token] = canonical;
      return { token, name: canonical, rejoined: true };
    }
    if (game.engine.dealt) throw new Error(JOIN_FAIL);
    game.engine = reduce(game.engine, { type: "add-player", name: clean });
    const token = makeToken();
    game.seats[token] = clean;
    return { token, name: clean, rejoined: false };
  }

  function broadcast(game) {
    const set = sockets.get(game.code);
    if (!set) return;
    for (const client of set) {
      if (client.ws.readyState !== 1) continue;
      const session = findToken(client.token);
      if (!session) continue;
      client.ws.send(JSON.stringify({ type: "state", state: present(game, session.viewer) }));
    }
  }

  async function mutate(game, action) {
    if (typeof action.type === "string" && action.type.startsWith("story-")) {
      applyStory(game, action);
      await persist();
      broadcast(game);
      return;
    }
    if (action.type === "free-seat") {
      const clean = String(action.name || "").trim();
      if (!clean) throw new Error("Choose a seat to free.");
      const entry = Object.entries(game.seats || {}).find(([, seat]) => seat.toLowerCase() === clean.toLowerCase());
      if (!entry) throw new Error("That seat is already free.");
      const [token] = entry;
      delete game.seats[token];
      for (const client of sockets.get(game.code) || []) {
        if (client.token !== token) continue;
        client.ws.close(4001, "seat freed");
        sockets.get(game.code)?.delete(client);
      }
      await persist();
      broadcast(game);
      return;
    }
    if (action.type === "chat") {
      const text = String(action.text || "").trim().slice(0, 800);
      if (!text) throw new Error("Write a message.");
      if (action.channel === "ashen" || action.channel === "lumen") throw new Error("Team chat is closed. Talk at the table.");
      const named = game.engine.players.find((p) => p.id === action.playerId) || game.engine.players.find((p) => p.name === action.playerId);
      const playerId = named?.id || action.playerId;
      const who = game.engine.players.find((p) => p.id === playerId) || game.engine.players.find((p) => p.name === action.seatName);
      const from = action.from === "gm" ? "gm" : "player";
      const seatName = who?.name || action.seatName || "";
      const name = from === "gm" ? "GM" : seatName || "Player";
      if (action.channel === "summon") {
        if (from === "gm") throw new Error("The GM can watch the summon chat.");
        const summoned = game.engine.summonedIds || [];
        const necro = who && who.alive && (who.roleId === "the-necroreclaimer" || who.tempRoleId === "the-necroreclaimer");
        if (!summoned.length) throw new Error("The summon chat is closed.");
        if (!who || (!necro && !summoned.includes(who.id))) throw new Error("The summon chat is closed.");
        if (game.engine.phase !== "lumination" && game.engine.phase !== "dawnAccord") throw new Error("The summon chat is closed.");
        game.chats.push({ id: game.seq++, channel: "summon", round: game.engine.round, from, playerId: who.id, name, seatName, text });
      } else {
        game.chats.push({ id: game.seq++, channel: "gm", from, playerId: who?.id || playerId, name, seatName, text });
      }
      if (game.chats.length > MAX_CHATS) game.chats = game.chats.slice(-MAX_CHATS);
      await persist();
      broadcast(game);
      return;
    }
    game.engine = reduce(game.engine, action);
    if (action.type === "end-game" && game.engine.winner) {
      const record = finishedRecord(game.engine, {
        id: game.code + "-" + Date.now(),
        code: game.code,
        endedAt: new Date().toISOString(),
      });
      if (record) {
        db.history = db.history || [];
        db.history.push({ ...record, gmToken: game.gmToken });
      }
    }
    if (action.type === "deal") {
      for (const chat of game.chats || []) {
        if (game.engine.players.some((p) => p.id === chat.playerId)) continue;
        const match = game.engine.players.find((p) => p.name === chat.seatName || p.name === chat.name);
        if (match) chat.playerId = match.id;
      }
    }
    await persist();
    broadcast(game);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "OPTIONS") {
      send(res, 204, "");
      return;
    }
    try {
      if (url.pathname.startsWith("/api/")) {
        await route(req, res, url);
        return;
      }
      serveStatic(res, url.pathname);
    } catch (error) {
      send(res, error.status || 400, { ok: false, error: error.message || "Something went wrong." });
    }
  });

  async function route(req, res, url) {
    if (req.method === "GET" && url.pathname === "/api/health") {
      if (!allow(`http:${clientKey(req)}`, 2400, 60 * 1000)) throw new Error("Too many requests from here. Wait a moment.");
      send(res, 200, { ok: true });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/briefing") {
      if (!allow(`http:${clientKey(req)}`, 2400, 60 * 1000)) throw new Error("Too many requests from here. Wait a moment.");
      send(res, 200, loadBriefing());
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/games") {
      if (!allow(`http:${clientKey(req)}`, 2400, 60 * 1000)) throw new Error("Too many requests from here. Wait a moment.");
      if (!allow(`create:${clientKey(req)}`, 30)) throw new Error("Too many tables were opened from here. Wait a few minutes.");
      if (Object.keys(db.games).length >= MAX_GAMES) throw new Error("The table list is full. Finish or leave an older game.");
      const body = await readBody(req);
      const gmName = cleanPlayerName(body.gmName) || "GM";
      const code = makeCode(db);
      const game = {
        code,
        gmToken: makeToken(),
        gmName,
        seats: Object.create(null),
        chats: [],
        statements: [],
        seq: 1,
        lastActive: Date.now(),
        story: { arcId: "portal-arc", pronouns: {}, active: null, preview: null },
        engine: freshTable(),
      };
      db.games[code] = game;
      await persist();
      send(res, 200, { ok: true, code, gmToken: game.gmToken, gmName });
      return;
    }

    const join = url.pathname.match(/^\/api\/games\/([^/]+)\/join$/i);
    if (req.method === "POST" && join) {
      if (!allow(`http:${clientKey(req)}`, 2400, 60 * 1000)) throw new Error("Too many requests from here. Wait a moment.");
      if (!allow(`join:${clientKey(req)}`, 300)) throw new Error("Too many join attempts from here. Wait a few minutes.");
      let body;
      try {
        body = await readBody(req);
      } catch {
        throw new Error(JOIN_FAIL);
      }
      const game = findGame(db, join[1]);
      if (!game) throw new Error(JOIN_FAIL);
      let seat;
      try {
        seat = seatToken(game, body.name);
      } catch {
        throw new Error(JOIN_FAIL);
      }
      touch(game);
      await persist();
      broadcast(game);
      const player = game.engine.players.find((p) => p.name === seat.name);
      send(res, 200, { ok: true, token: seat.token, playerId: player?.id || seat.name, code: game.code, rejoined: seat.rejoined });
      return;
    }

    if (url.pathname.startsWith("/api/agent")) {
      send(res, 404, { ok: false, error: "There is no agent API." });
      return;
    }

    const session = findToken((req.headers.authorization || "").replace(/^Bearer\s+/i, ""));
    if (!session) {
      const error = new Error("That seat token is not valid.");
      error.status = 401;
      throw error;
    }
    const tokenKey = session.viewer.kind === "gm" ? session.game.gmToken : (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (req.method === "GET" && url.pathname === "/api/state") {
      if (!allow(`state:${tokenKey}`, 240, 60 * 1000)) throw new Error("Too many requests. Wait a moment.");
      touch(session.game);
      send(res, 200, present(session.game, session.viewer));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/action") {
      if (!allow(`action:${tokenKey}`, 120, 60 * 1000)) throw new Error("Too many actions. Wait a moment.");
      const body = await readBody(req);
      if (session.viewer.kind === "player") {
        if (ensureStory(session.game).active) throw new Error("A story beat is on the table. Wait for the GM to release it.");
        const allowed = new Set(["submit", "vote", "notes", "chat", "invite-response"]);
        if (!allowed.has(body.type)) throw new Error("Players cannot do that.");
        body.playerId = session.viewer.playerId;
        body.seatName = session.viewer.name;
        if (body.type === "chat") body.from = "player";
      }
      if (body.type === "chat" && !allow(`chat:${session.game.code}:${session.viewer.kind}:${session.viewer.name || "gm"}`, 30, 60 * 1000)) {
        throw new Error("Too many messages. Wait a moment.");
      }
      touch(session.game);
      await mutate(session.game, body);
      send(res, 200, { ok: true, state: present(session.game, session.viewer) });
      return;
    }
    throw new Error("Unknown route.");
  }

  const timerPulse = setInterval(() => {
    const now = Date.now();
    for (const game of Object.values(db.games)) {
      const timer = game.engine?.phaseTimer;
      if (!timer || timer.status !== "running" || !timer.endsAt || now < timer.endsAt) continue;
      game.engine = {
        ...game.engine,
        phaseTimer: timer.phase !== game.engine.phase || Number(timer.round) !== Number(game.engine.round)
          ? null
          : { ...timer, status: "expired", endsAt: null, remainingMs: 0 },
      };
      persist().catch(() => {}).finally(() => broadcast(game));
    }
  }, 400);
  timerPulse.unref();

  const idleMs = Number(options.idleMs) > 0 ? Number(options.idleMs) : idleLimitMs();
  const idleSweep = setInterval(() => {
    const cutoff = Date.now() - idleMs;
    let changed = false;
    for (const [code, game] of Object.entries(db.games)) {
      if ((game.lastActive || 0) > cutoff) continue;
      for (const client of sockets.get(code) || []) {
        try { client.ws.close(4001, "table expired"); } catch {}
      }
      sockets.delete(code);
      delete db.games[code];
      changed = true;
    }
    if (changed) persist().catch(() => {});
  }, Math.min(60 * 1000, Math.max(50, idleMs)));
  idleSweep.unref();

  const wss = new WebSocketServer({
    server,
    path: "/ws",
    maxPayload: WS_MAX_PAYLOAD,
    perMessageDeflate: false,
    verifyClient: (info, done) => {
      if (!originAllowed(info.req, production)) {
        done(false, 403, "Forbidden");
        return;
      }
      done(true);
    },
  });
  wss.on("error", () => {});
  wss.on("connection", (ws, req) => {
    ws.on("error", () => {
      try { ws.close(); } catch {}
    });
    if (!allow(`ws:${clientKey(req)}`, 60)) {
      ws.close(4008, "rate limited");
      return;
    }
    let client = null;
    let gameCode = "";
    const authTimer = setTimeout(() => {
      if (!client) ws.close(4001, "auth timeout");
    }, 5000);
    ws.on("message", (raw) => {
      if (client) {
        const game = Object.hasOwn(db.games, gameCode) ? db.games[gameCode] : null;
        if (game) touch(game);
        return;
      }
      if (!allow(`ws-auth:${clientKey(req)}`, 40, 60 * 1000)) {
        ws.close(4008, "rate limited");
        return;
      }
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        ws.close(4001, "bad auth");
        return;
      }
      const token = typeof message?.token === "string" ? message.token : "";
      const session = message?.type === "auth" ? findToken(token) : null;
      if (!session) {
        ws.close(4001, "bad token");
        return;
      }
      clearTimeout(authTimer);
      client = { ws, token };
      gameCode = session.game.code;
      if (!sockets.has(gameCode)) sockets.set(gameCode, new Set());
      sockets.get(gameCode).add(client);
      touch(session.game);
      broadcast(session.game);
    });
    ws.on("close", () => {
      clearTimeout(authTimer);
      if (!client) return;
      sockets.get(gameCode)?.delete(client);
      const game = Object.hasOwn(db.games, gameCode) ? db.games[gameCode] : null;
      if (game) broadcast(game);
    });
  });

  return new Promise((resolve) => {
    server.listen(port, "0.0.0.0", () => {
      const address = server.address();
      resolve({
        server,
        port: address.port,
        close() {
          clearInterval(timerPulse);
          clearInterval(idleSweep);
          wss.close();
          return new Promise((done) => server.close(() => done()));
        },
      });
    });
  });
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".json": "application/json",
  ".ico": "image/x-icon",
};

function serveStatic(res, pathname) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const file = path.normalize(path.join(DIST, requested));
  if (!file.startsWith(DIST)) {
    send(res, 403, { ok: false, error: "Forbidden." });
    return;
  }
  const target = fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(DIST, "index.html");
  if (!fs.existsSync(target)) {
    send(res, 503, { ok: false, error: "The client has not been built. Run npm start." });
    return;
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(target)] || "application/octet-stream" });
  fs.createReadStream(target).pipe(res);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 47831);
  start(port).then(({ port: bound }) => {
    console.log(`Ashes of Lumination listening on http://127.0.0.1:${bound}`);
  });
}

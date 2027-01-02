import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { WebSocket } from "ws";
import { start } from "../server/index.js";
import { reduce, viewFor } from "../server/table.mjs";
import { applyForcedDeal, blankState } from "../sim/dist/engine.js";

async function call(port, path, { token, body, raw } = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: body || raw ? "POST" : "GET",
    headers: {
      ...(body || raw ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let data = text;
  if (text.startsWith("{") || text.startsWith("[")) data = JSON.parse(text);
  return { status: res.status, data };
}

function openSocket(port, options = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, options);
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
    ws.once("unexpected-response", (_req, res) => reject(new Error("status " + res.statusCode)));
  });
}

test("an oversized WebSocket frame or fragments leave the server up", async () => {
  const { port, close } = await start(0);
  try {
    const whole = await openSocket(port);
    const closed = new Promise((resolve) => whole.once("close", (code) => resolve(code)));
    whole.send(Buffer.alloc(20000, 97));
    await closed;
    assert.equal((await call(port, "/api/health")).status, 200);

    const split = await openSocket(port);
    const splitClosed = new Promise((resolve) => split.once("close", (code) => resolve(code)));
    split.send(Buffer.alloc(10000, 98), { fin: false });
    split.send(Buffer.alloc(10000, 99), { fin: true });
    await splitClosed;
    const health = await call(port, "/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);
  } finally {
    await close();
  }
});

test("join errors stay uniform for missing rooms, bad JSON, dealt rooms, and taken seats", async () => {
  const { port, close } = await start(0);
  try {
    const created = await call(port, "/api/games", { body: { gmName: "Caden" } });
    const joined = await call(port, `/api/games/${created.data.code}/join`, { body: { name: "Ava" } });
    assert.equal(joined.status, 200);
    const missing = await call(port, "/api/games/ZZZZZZZZ/join", { body: { name: "Ava" } });
    const missingBad = await call(port, "/api/games/ZZZZZZZZ/join", { raw: "{nope" });
    const realBad = await call(port, `/api/games/${created.data.code}/join`, { raw: "{nope" });
    const taken = await call(port, `/api/games/${created.data.code}/join`, { body: { name: "Ava" } });
    for (const row of [missing, missingBad, realBad, taken]) {
      assert.equal(row.status, 400);
      assert.equal(row.data.error, "That room could not be joined.");
    }
    assert.equal((await call(port, "/api/action", { token: created.data.gmToken, body: { type: "deal" } })).status, 400);
    for (const name of ["Ben", "Cara", "Dee", "Eli"]) {
      assert.equal((await call(port, `/api/games/${created.data.code}/join`, { body: { name } })).status, 200);
    }
    assert.equal((await call(port, "/api/action", { token: created.data.gmToken, body: { type: "deal" } })).status, 200);
    const dealt = await call(port, `/api/games/${created.data.code}/join`, { body: { name: "Nova" } });
    assert.equal(dealt.data.error, missing.data.error);
  } finally {
    await close();
  }
});

test("a dead seat can vote only under the final-vote rules", () => {
  let state = applyForcedDeal({ ...blankState(), holdWin: true, designDefaults: { D47: false } }, [
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
    { name: "Dee", roleId: "the-ashen-tyrant" },
    { name: "Eli", roleId: "the-red-scar" },
  ]);
  const id = (name) => state.players.find((player) => player.name === name).id;
  state = reduce({ ...state, holdWin: true }, { type: "start" });
  state = reduce(state, { type: "gm-kill", playerId: id("Ann") });
  state = reduce(state, { type: "resolve" });
  state = reduce(state, { type: "resolve" });
  assert.equal(state.phase, "dawnAccord");
  for (const name of ["Ben", "Cara", "Dee", "Eli"]) {
    state = reduce(state, { type: "submit", playerId: id(name), kind: "nomination", targetId: id("Dee") });
  }
  state = reduce(state, { type: "close-nominations" });
  const menu = viewFor(state, { kind: "player", playerId: id("Ann"), name: "Ann" }, { chats: [], statements: [], code: "R" }).menu;
  assert.ok(menu.some((item) => item.id === "vote"));
  state = reduce(state, { type: "vote", playerId: id("Ann"), choice: id("Dee") });
  assert.throws(() => reduce(state, { type: "vote", playerId: id("Ann"), choice: "SAVE" }), /Vote submitted/);
  for (const name of ["Ben", "Cara", "Dee", "Eli"]) {
    state = reduce(state, { type: "vote", playerId: id(name), choice: "skip" });
  }
  state = reduce(state, { type: "resolve" });
  state = reduce(state, { type: "resolve" });
  state = reduce(state, { type: "resolve" });
  state = reduce(state, { type: "close-nominations" });
  assert.equal(state.phase, "dawnAccord");
  assert.equal(state.players.find((player) => player.name === "Ann").finalVoteAvailable, false);
  const spent = viewFor(state, { kind: "player", playerId: id("Ann"), name: "Ann" }, { chats: [], statements: [], code: "R" });
  assert.equal(spent.menu.some((item) => item.id === "vote"), false);
  assert.throws(() => reduce(state, { type: "vote", playerId: id("Ann"), choice: "SAVE" }), /cannot vote/);
});

function upgradeStatus(port, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: "/ws",
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
        ...headers,
      },
    });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
}

test("WebSocket Origin allows the app, localhost, and Render hosts", async () => {
  const { port, close } = await start(0);
  try {
    const local = await openSocket(port, { origin: `http://127.0.0.1:${port}` });
    local.close();
    const grok = await openSocket(port, { origin: "https://ashes-of-lumination.apps.grok.bot" });
    grok.close();
    const render = await openSocket(port, { origin: "https://ashes-of-lumination.onrender.com" });
    render.close();
    await assert.rejects(() => openSocket(port, { origin: "https://evil.example" }), /403|Unexpected/);
    await assert.rejects(() => openSocket(port, { origin: "https://attacker-owned.onrender.com" }), /403|Unexpected/);
    assert.equal(await upgradeStatus(port, { Host: "evil.example", Origin: "https://evil.example" }), 403);
    assert.equal((await call(port, "/api/health")).status, 200);
  } finally {
    await close();
  }
});

test("production WebSocket handshakes require an allowed Origin", async () => {
  const { port, close } = await start(0, { production: true });
  try {
    assert.equal(await upgradeStatus(port, { Host: "127.0.0.1" }), 403);
    assert.equal(await upgradeStatus(port, { Host: "evil.example", Origin: "https://evil.example" }), 403);
    assert.equal(await upgradeStatus(port, { Origin: "https://ashes-of-lumination.apps.grok.bot" }), 101);
    assert.equal(await upgradeStatus(port, { Origin: "https://ashes-of-lumination.onrender.com" }), 101);
    assert.equal(await upgradeStatus(port, { Origin: `http://127.0.0.1:${port}` }), 403);
  } finally {
    await close();
  }
});

test("ALLOWED_ORIGINS replaces the default WebSocket allowlist", async () => {
  const previous = process.env.ALLOWED_ORIGINS;
  process.env.ALLOWED_ORIGINS = "https://table.example";
  const { port, close } = await start(0, { production: true });
  try {
    assert.equal(await upgradeStatus(port, { Origin: "https://table.example" }), 101);
    assert.equal(await upgradeStatus(port, { Origin: "https://ashes-of-lumination.apps.grok.bot" }), 403);
  } finally {
    await close();
    if (previous == null) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = previous;
  }
});

test("idle rooms expire and names stay in a short safe character set", async () => {
  const { port, close } = await start(0, { idleMs: 80 });
  try {
    const created = await call(port, "/api/games", { body: { gmName: "Caden" } });
    assert.equal(created.status, 200);
    const bad = await call(port, `/api/games/${created.data.code}/join`, { body: { name: "<img src=x>" } });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.error, "That room could not be joined.");
    const ok = await call(port, `/api/games/${created.data.code}/join`, { body: { name: "Ava-1" } });
    assert.equal(ok.status, 200, ok.data.error || "");
    await new Promise((resolve) => setTimeout(resolve, 200));
    const gone = await call(port, `/api/games/${created.data.code}/join`, { body: { name: "Ben" } });
    assert.equal(gone.status, 400);
    assert.equal(gone.data.error, "That room could not be joined.");
    assert.equal((await call(port, "/api/state", { token: created.data.gmToken })).status, 401);
  } finally {
    await close();
  }
});

test("an active WebSocket keeps a room alive, and a silent socket does not", async () => {
  const { port, close } = await start(0, { idleMs: 120 });
  try {
    const created = await call(port, "/api/games", { body: { gmName: "Caden" } });
    const ws = await openSocket(port);
    const authed = new Promise((resolve, reject) => {
      ws.once("message", () => resolve());
      ws.once("error", reject);
    });
    ws.send(JSON.stringify({ type: "auth", token: created.data.gmToken }));
    await authed;
    const started = Date.now();
    while (Date.now() - started < 280) {
      ws.send(JSON.stringify({ type: "ping" }));
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.equal((await call(port, "/api/state", { token: created.data.gmToken })).status, 200);
    const closed = new Promise((resolve) => ws.once("close", () => resolve()));
    await new Promise((resolve) => setTimeout(resolve, 280));
    await closed;
    assert.equal((await call(port, "/api/state", { token: created.data.gmToken })).status, 401);
  } finally {
    await close();
  }
});

test("a malformed ALLOWED_ORIGINS value logs a startup warning", async () => {
  const previous = process.env.ALLOWED_ORIGINS;
  const warnings = [];
  const original = console.warn;
  console.warn = (message) => warnings.push(String(message));
  process.env.ALLOWED_ORIGINS = "not a url, also-bad";
  const { close } = await start(0, { production: true });
  try {
    assert.ok(warnings.some((line) => /ALLOWED_ORIGINS/.test(line) && /malformed|ignored/.test(line)));
  } finally {
    console.warn = original;
    await close();
    if (previous == null) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = previous;
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { start } from "../server/index.js";
import { freshTable, reduce, viewFor } from "../server/table.mjs";
import WebSocket from "ws";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { ROLES, applyForcedDeal, blankState, resolveAshFall, setAshTouched, startRound, submitPlayerAction } from "../sim/dist/engine.js";

async function call(port, path, { token, body } = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = text;
  if (text.startsWith("{") || text.startsWith("[")) data = JSON.parse(text);
  return { status: res.status, data };
}

async function seated(port, names) {
  const created = await call(port, "/api/games", { body: { gmName: "Caden" } });
  assert.equal(created.status, 200);
  assert.equal(created.data.agentKey, undefined);
  const players = [];
  for (const name of names) {
    const joined = await call(port, `/api/games/${created.data.code}/join`, { body: { name } });
    assert.equal(joined.status, 200, joined.data.error || "");
    players.push({ name, ...joined.data });
  }
  const gm = (body) => call(port, "/api/action", { token: created.data.gmToken, body });
  assert.equal((await gm({ type: "deal" })).status, 200);
  if (names.length >= 10) {
    assert.equal((await gm({ type: "suggest-soulbound" })).status, 200);
  }
  const started = await gm({ type: "resolve" });
  assert.equal(started.status, 200, started.data.error || "");
  assert.equal(started.data.state.phase, "ashFall");
  assert.equal(started.data.state.settings.automate, false);
  return { code: created.data.code, gmToken: created.data.gmToken, gm, players };
}

test("the 26 role descriptions come from the existing ability text", () => {
  assert.equal(ROLES.length, 26);
  const thin = ROLES.filter((role) => (role.ability || "").trim().length < 180).map((role) => role.name).sort();
  assert.deepEqual(thin, ["The Ashen Child", "The Foresight Elder", "The Integrity Warden", "Voice of the Accord"]);
  assert.match(ROLES.find((role) => role.id === "the-integrity-warden").ability, /Ash Touched, Mire Touched/);
  assert.match(ROLES.find((role) => role.id === "the-shadow-blade").ability, /succession/);
});

test("a night action locks, the summary stays unapplied, and a void stops the kill", async () => {
  const { port, close } = await start(0);
  try {
    const { code, gmToken, gm, players } = await seated(port, ["Ava", "Ben", "Cara", "Dee", "Eli"]);
    let actor = null;
    for (const player of players) {
      const view = await call(port, "/api/state", { token: player.token });
      const item = (view.data.menu || []).find((entry) => entry.ability === "kill" && entry.kind !== "note");
      if (!item) continue;
      const target = item.targets.find((person) => person.id !== view.data.you.id) || item.targets[0];
      const sent = await call(port, "/api/action", { token: player.token, body: { type: "submit", ability: "kill", targetId: target.id } });
      assert.equal(sent.status, 200, sent.data.error || "");
      const other = item.targets.find((person) => person.id !== target.id) || target;
      const second = await call(port, "/api/action", { token: player.token, body: { type: "submit", ability: "kill", targetId: other.id } });
      assert.equal(second.status, 200, second.data.error || "");
      const locked = await call(port, "/api/state", { token: player.token });
      const kill = locked.data.menu.find((entry) => entry.ability === "kill");
      assert.match(kill.lockedIn, new RegExp(other.name));
      actor = { name: player.name, target: other.name };
      break;
    }
    assert.ok(actor);
    const preview = await call(port, "/api/state", { token: gmToken });
    assert.match(preview.data.ashfallSummary.headline, /Nothing here has been applied/);
    const kills = preview.data.ashfallSummary.lines.filter((line) => line.text.includes(actor.name) && line.text.includes("night kill"));
    assert.equal(kills.length, 1);
    assert.ok(kills[0].text.includes(actor.target));
    assert.ok(preview.data.intentLog.some((line) => line.includes(actor.name)));
    assert.equal(preview.data.logArchive.length, 0);
    assert.ok(preview.data.players.every((p) => p.alive));
    assert.equal(preview.data.nightProgress.received >= 1, true);
    const secret = preview.data.ashfallSummary.lines.find((line) => line.text.includes("night kill")).text;
    for (const player of players) {
      const view = (await call(port, "/api/state", { token: player.token })).data;
      assert.equal(view.kind, "player");
      assert.equal(view.ashfallSummary, undefined);
      assert.equal(view.nightActions, undefined);
      assert.equal(view.intentLog, undefined);
      assert.equal(view.logArchive, undefined);
      assert.equal(view.log, undefined);
      assert.equal(view.votes, undefined);
      assert.equal(view.nightProgress, undefined);
      assert.equal(view.reminders, undefined);
      const raw = JSON.stringify(view);
      assert.equal(raw.includes(secret), false);
      assert.equal(raw.includes("Ashfall summary"), false);
    }
    const night = preview.data.nightActions.find((action) => action.plain.includes(actor.name));
    const wiped = await gm({ type: "edit-night", actionId: night.id, void: true });
    assert.equal(wiped.status, 200, wiped.data.error || "");
    assert.ok(wiped.data.state.ashfallSummary.lines.some((line) => line.projection === "No effect from a skip."));
    const undone = await gm({ type: "edit-night", actionId: night.id, undo: true });
    assert.equal(undone.status, 200, undone.data.error || "");
    assert.equal(undone.data.state.nightActions.find((item) => item.id === night.id).voided, false);
    assert.equal((await gm({ type: "edit-night", actionId: night.id, void: true })).status, 200);
    const resolved = await gm({ type: "resolve" });
    assert.equal(resolved.status, 200, resolved.data.error || "");
    assert.equal(resolved.data.state.phase, "lumination");
    assert.ok(resolved.data.state.players.every((p) => p.alive));
    assert.ok(resolved.data.state.logArchive.some((segment) => segment.title.startsWith("Ash Fall") && segment.lines.some((line) => line.startsWith("Nobody died."))));
    for (const player of players) {
      const view = (await call(port, "/api/state", { token: player.token })).data;
      assert.ok(view.publicLog.some((line) => line.text === "Nobody died tonight."));
      assert.ok(view.publicLog.every((line) => /^(Died tonight:|Nobody died tonight\.|Nominations:|Votes:|A Sunmark|The shot|.* has died\.)$/.test(line.text)));
      const raw = JSON.stringify(view);
      assert.equal(raw.includes(secret), false);
      assert.equal(raw.includes("Ash Fall kill"), false);
      assert.equal(view.you.inbox.every((item) => item.text.includes(view.you.name) || !/targeted|marked .* for a night kill/i.test(item.text)), true);
    }
    const note = preview.data.ashfallSummary.lines.find((line) => line.playerId);
    const sent = await gm({ type: "chat", channel: "gm", from: "gm", playerId: note.playerId, text: "Your night action is recorded." });
    assert.equal(sent.status, 200);
    const told = players.find((p) => p.name === note.actorName);
    const heard = (await call(port, "/api/state", { token: told.token })).data;
    assert.ok(heard.chats.some((c) => c.text === "Your night action is recorded."));
    const stranger = players.find((p) => p.name !== note.actorName);
    const quiet = (await call(port, "/api/state", { token: stranger.token })).data;
    assert.equal(quiet.chats.some((c) => c.text === "Your night action is recorded."), false);
    assert.equal(resolved.data.state.intentLog.some((line) => line.includes("night kill")), false);
    const gone = await call(port, `/api/agent/${code}/state`);
    assert.equal(gone.status, 404);
    const team = await call(port, "/api/action", { token: players[0].token, body: { type: "chat", channel: "ashen", text: "team" } });
    assert.equal(team.status, 400);
  } finally {
    await close();
  }
});

test("nominations and votes lock during the Dawn Accord, and manual mode does not pick an execution", async () => {
  const { port, close } = await start(0);
  try {
    const { gm, gmToken, players } = await seated(port, ["Ava", "Ben", "Cara", "Dee", "Eli"]);
    assert.equal((await gm({ type: "resolve" })).data.state.phase, "lumination");
    const early = await call(port, "/api/action", {
      token: players[0].token,
      body: { type: "submit", kind: "nomination", targetId: "nobody" },
    });
    assert.equal(early.status, 400);
    assert.match(early.data.error, /cannot nominate now/);
    let state = (await gm({ type: "resolve" })).data.state;
    assert.equal(state.phase, "dawnAccord");
    assert.equal(state.ballot.length, 0);
    const blocked = await gm({ type: "resolve" });
    assert.equal(blocked.status, 400);
    assert.match(blocked.data.error, /Choose an execution/);
    for (const player of players) {
      const view = await call(port, "/api/state", { token: player.token });
      const other = state.players.find((p) => p.alive && p.id !== view.data.you.id);
      const nominated = await call(port, "/api/action", { token: player.token, body: { type: "submit", kind: "nomination", targetId: other.id } });
      assert.equal(nominated.status, 200, nominated.data.error || "");
      const note = await call(port, "/api/state", { token: player.token });
      assert.ok(note.data.menu.some((entry) => entry.text === "Nomination submitted"));
    }
    state = (await call(port, "/api/state", { token: gmToken })).data;
    assert.ok(state.nominations.length === 5);
    assert.ok(state.ballot.length > 0);
    assert.equal(state.intentLog.some((line) => /nominat/i.test(line)), false);
    for (const player of players) {
      const voted = await call(port, "/api/action", { token: player.token, body: { type: "vote", choice: state.ballot[0].id } });
      assert.equal(voted.status, 200, voted.data.error || "");
      const again = await call(port, "/api/action", { token: player.token, body: { type: "vote", choice: "NO_EXEC" } });
      if (state.ballot[0].id !== "NO_EXEC") assert.equal(again.status, 400);
    }
    const closed = await gm({ type: "resolve", execute: "NO_EXEC" });
    assert.equal(closed.status, 200, closed.data.error || "");
    assert.ok(closed.data.state.players.every((p) => p.alive));
    assert.ok(closed.data.state.phase === "ashFall" || closed.data.state.phase === "ended");
  } finally {
    await close();
  }
});

function linked(node, name, roleId, roleName) {
  if (!node || typeof node !== "object") return false;
  if (node.name === name && (node.roleId === roleId || node.roleName === roleName)) return true;
  return Object.values(node).some((value) => linked(value, name, roleId, roleName));
}

test("Ashen Mind list, GM kill and mire notes, and no automatic ending", () => {
  const seats = [
    { name: "Tess", roleId: "the-ashen-tyrant" },
    { name: "Mina", roleId: "the-ashen-mind" },
    { name: "Vera", roleId: "voice-of-the-accord" },
    { name: "Fern", roleId: "the-foresight-elder" },
    { name: "Cora", roleId: "the-civic-luminary" },
  ];
  let state = applyForcedDeal(blankState(), seats);
  assert.equal(state.dealt, true);
  state = startRound({ ...state, holdWin: true }, true);
  const byName = (name) => state.players.find((p) => p.name === name);
  const extras = { chats: [], statements: [], code: "MIND" };
  const mindView = viewFor(state, { kind: "player", playerId: byName("Mina").id, name: "Mina" }, extras);
  const otherView = viewFor(state, { kind: "player", playerId: byName("Vera").id, name: "Vera" }, extras);
  const again = viewFor(state, { kind: "player", playerId: byName("Mina").id, name: "Mina" }, extras);
  assert.deepEqual(again.mindList, mindView.mindList);
  assert.equal(otherView.mindList, undefined);
  assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(otherView)), "mindList"), false);
  const dealt = new Set(state.players.map((p) => p.roleId));
  const unclaimed = ROLES.map((role) => role.id).filter((id) => !dealt.has(id)).sort();
  const fern = mindView.mindList.find((row) => row.name === "Fern");
  const cora = mindView.mindList.find((row) => row.name === "Cora");
  const vera = mindView.mindList.find((row) => row.name === "Vera");
  assert.equal(vera.roleId, "voice-of-the-accord");
  assert.equal(mindView.mindList.find((row) => row.name === "Tess").roleId, "the-ashen-tyrant");
  assert.equal(mindView.mindList.find((row) => row.name === "Mina").roleId, "the-ashen-mind");
  assert.equal(cora.roleId, unclaimed[0]);
  assert.equal(fern.roleId, unclaimed[1]);
  assert.equal(dealt.has(fern.roleId), false);
  assert.equal(dealt.has(cora.roleId), false);
  assert.equal(linked(mindView, "Fern", "the-foresight-elder", "The Foresight Elder"), false);
  assert.equal(linked(mindView, "Cora", "the-civic-luminary", "The Civic Luminary"), false);
  assert.equal(mindView.you.inbox.some((item) => item.text.startsWith("Start-of-round snapshot")), false);
  for (const item of mindView.you.inbox) {
    assert.equal(item.text.includes("Fern") && item.text.includes("The Foresight Elder"), false);
    assert.equal(item.text.includes("Cora") && item.text.includes("The Civic Luminary"), false);
  }

  state = reduce(state, { type: "gm-mire", playerId: byName("Vera").id });
  const gm = viewFor(state, { kind: "gm", name: "Caden" }, extras);
  assert.equal(gm.players.find((p) => p.name === "Vera").gmMire, true);
  assert.ok(gm.intentLog.some((line) => line.includes("GM marked Vera Mire Touched")));
  const veraView = viewFor(state, { kind: "player", playerId: byName("Vera").id, name: "Vera" }, extras);
  assert.equal(JSON.stringify(veraView).includes("gmMire"), false);
  assert.equal(veraView.you.inbox.some((item) => /mire/i.test(item.text)), false);
  state = reduce(state, { type: "undo-mire", playerId: byName("Vera").id });
  assert.equal(viewFor(state, { kind: "gm", name: "Caden" }, extras).players.find((p) => p.name === "Vera").gmMire, false);

  state = reduce(state, { type: "ash-touched", playerId: byName("Vera").id });
  assert.equal(viewFor(state, { kind: "gm", name: "Caden" }, extras).players.find((p) => p.name === "Vera").ashTouched, true);
  state = reduce(state, { type: "undo-ash", playerId: byName("Vera").id });
  assert.equal(viewFor(state, { kind: "gm", name: "Caden" }, extras).players.find((p) => p.name === "Vera").ashTouched, false);

  state = reduce(state, { type: "gm-kill", playerId: byName("Vera").id });
  const afterKill = viewFor(state, { kind: "player", playerId: byName("Mina").id, name: "Mina" }, extras);
  assert.equal(afterKill.seats.find((seat) => seat.name === "Vera").alive, false);
  assert.ok(afterKill.publicLog.some((line) => line.text === "Died tonight: Vera."));
  assert.ok(viewFor(state, { kind: "gm", name: "Caden" }, extras).intentLog.some((line) => line.includes("GM killed Vera")));
  assert.equal(state.winner || "", "");
  assert.notEqual(viewFor(state, { kind: "gm", name: "Caden" }, extras).phase, "ended");
  state = reduce(state, { type: "undo-kill", playerId: byName("Vera").id });
  const revived = viewFor(state, { kind: "player", playerId: byName("Mina").id, name: "Mina" }, extras);
  assert.equal(revived.seats.find((seat) => seat.name === "Vera").alive, true);
  assert.equal(revived.publicLog.some((line) => line.text.includes("Vera")), false);

  const killedMind = reduce(state, { type: "gm-kill", playerId: byName("Mina").id });
  const deadMind = viewFor(killedMind, { kind: "player", playerId: byName("Mina").id, name: "Mina" }, extras);
  assert.equal(deadMind.you.alive, false);
  assert.ok(deadMind.mindList.length === 5);
  assert.equal(deadMind.mindList.find((row) => row.name === "Fern").roleId, fern.roleId);
  state = reduce(killedMind, { type: "undo-kill", playerId: byName("Mina").id });

  state = reduce(state, { type: "gm-kill", playerId: byName("Tess").id });
  const suggested = viewFor(state, { kind: "gm", name: "Caden" }, extras);
  assert.equal(suggested.winner, null);
  assert.notEqual(suggested.phase, "ended");
  assert.equal(suggested.suggestedWinner, "lumen");
  assert.match(suggested.intentLog.join("\n") + (suggested.log || []).map((line) => line.text).join("\n"), /win condition met/i);
  assert.throws(() => reduce(state, { type: "end-game", winner: "lumen", confirm: false }), /Confirm/);
  state = reduce(state, { type: "end-game", winner: "lumen", confirm: true });
  const ended = viewFor(state, { kind: "gm", name: "Caden" }, extras);
  assert.equal(ended.phase, "ended");
  assert.equal(ended.winner, "lumen");
  const mindEnded = viewFor(state, { kind: "player", playerId: byName("Mina").id, name: "Mina" }, extras);
  assert.equal(linked(mindEnded.mindList, "Fern", "the-foresight-elder", "The Foresight Elder"), false);
  assert.equal(linked(mindEnded.reveal, "Cora", "the-civic-luminary", "The Civic Luminary"), false);
  assert.equal(mindEnded.recap.players.find((row) => row.name === "Fern").roleId, "the-foresight-elder");
  assert.equal(mindEnded.recap.players.find((row) => row.name === "Cora").roleId, "the-civic-luminary");
});

test("new faction symbols, remnant portraits, and Ashen immunity to Ash and Mire Touched", () => {
  const hash = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  assert.equal(hash("public/symbols/symbol-lumen-128.webp"), "bdbca36ec89472ffc5ae6b91bf03ac4d216115aa07f7b4782f0e7a1aefa0d563");
  assert.equal(hash("public/symbols/symbol-unaligned-128.webp"), "4b7ba99d98e9b3e196c0981734c817af5c74683c6ddc5e5af4cfc88db16dcaae");
  assert.equal(hash("public/portraits-remnant/the-ashen-child-remnant.webp"), "c227d4a90cf26130b784ce2243e16cbfafe31bb4f2df5ef380f2e789919f613a");
  const slugs = fs.readdirSync("public/portraits").filter((name) => name.endsWith(".webp")).map((name) => name.replace(/\.webp$/, ""));
  assert.equal(slugs.length, 28);
  assert.ok(slugs.includes("the-luminary-paradox"));
  assert.ok(slugs.includes("the-luminary-paradox-lumen"));
  assert.ok(slugs.includes("the-luminary-paradox-ashen"));
  for (const slug of slugs) assert.equal(fs.existsSync(`public/portraits-remnant/${slug}-remnant.webp`), true, slug);
  for (const file of [
    "public/portraits/the-luminary-paradox-lumen.webp",
    "public/portraits/the-luminary-paradox-ashen.webp",
    "public/portraits-remnant/the-luminary-paradox-lumen-remnant.webp",
    "public/portraits-remnant/the-luminary-paradox-ashen-remnant.webp",
  ]) assert.ok(fs.statSync(file).size > 1000, file);

  let state = applyForcedDeal(blankState(), [
    { name: "Tor", roleId: "the-ashen-tyrant", ashTouched: true },
    { name: "Mire", roleId: "the-ashen-mirebane" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cora", roleId: "the-civic-luminary" },
  ]);
  const id = (name) => state.players.find((p) => p.name === name).id;
  assert.equal(state.players.find((p) => p.name === "Tor").ashTouched, false);
  assert.match(state.log.map((line) => line.text).join("\n"), /Ashen are immune/);
  state = setAshTouched(state, id("Tor"));
  assert.equal(state.players.find((p) => p.name === "Tor").ashTouched, false);
  state = setAshTouched(state, id("Ann"));
  assert.equal(state.players.find((p) => p.name === "Ann").ashTouched, true);
  assert.equal(state.players.find((p) => p.name === "Tor").ashTouched, false);
  const refused = reduce({ ...state, holdWin: true }, { type: "gm-mire", playerId: id("Tor") });
  assert.equal(refused.players.find((p) => p.name === "Tor").gmMire, undefined);
  assert.equal(refused.players.find((p) => p.name === "Tor").mireTouched, false);
  const noted = reduce(refused, { type: "gm-mire", playerId: id("Ann") });
  assert.equal(noted.players.find((p) => p.name === "Ann").gmMire, true);
  const annView = viewFor(noted, { kind: "player", playerId: id("Ann"), name: "Ann" }, { chats: [], statements: [], code: "ART" });
  assert.equal(JSON.stringify(annView).includes("gmMire"), false);

  state = startRound({ ...state, holdWin: true }, true);
  const mire = state.players.find((p) => p.name === "Mire");
  const tor = state.players.find((p) => p.name === "Tor");
  state = submitPlayerAction(state, mire, "Mirebane poison", [tor.id], false, "", "ashFall", false);
  state = resolveAshFall(state);
  assert.equal(state.players.find((p) => p.name === "Tor").mireTouched, false);
  assert.equal(state.players.find((p) => p.name === "Tor").poisonCount, 0);
  assert.match(state.log.map((line) => line.text).join("\n"), /Poison on Tor did not land: Ashen are immune to Mire Touched/);
});

test("the phase timer stays in sync and the recap appears only after End game", async () => {
  const extras = { chats: [], statements: [], code: "TIME" };
  let state = applyForcedDeal(blankState(), [
    { name: "Tess", roleId: "the-ashen-tyrant" },
    { name: "Mina", roleId: "the-ashen-mind" },
    { name: "Vera", roleId: "voice-of-the-accord" },
    { name: "Fern", roleId: "the-foresight-elder" },
    { name: "Cora", roleId: "the-civic-luminary" },
  ]);
  state = { ...state, holdWin: true };
  const id = (name) => state.players.find((player) => player.name === name).id;
  const before = viewFor(state, { kind: "player", playerId: id("Mina"), name: "Mina" }, extras);
  assert.equal(before.recap, undefined);
  assert.equal(JSON.stringify(before).includes('"recap"'), false);
  state = reduce(state, { type: "timer-start", minutes: 1 });
  const phase = state.phase;
  const gmTimer = viewFor(state, { kind: "gm", name: "Caden" }, extras).timer;
  const playerTimer = viewFor(state, { kind: "player", playerId: id("Mina"), name: "Mina" }, extras).timer;
  assert.equal(gmTimer.status, "running");
  assert.ok(gmTimer.remainingMs > 50000);
  assert.ok(Math.abs(gmTimer.remainingMs - playerTimer.remainingMs) < 2000);
  state = reduce(state, { type: "timer-pause" });
  const paused = viewFor(state, { kind: "player", playerId: id("Vera"), name: "Vera" }, extras);
  assert.equal(paused.phase, phase);
  assert.equal(paused.timer.status, "paused");
  assert.equal(paused.recap, undefined);
  const added = reduce(state, { type: "timer-add", seconds: 30 });
  assert.ok(viewFor(added, { kind: "gm", name: "Caden" }, extras).timer.remainingMs > paused.timer.remainingMs + 20000);
  state = reduce(state, { type: "timer-stop" });
  assert.equal(viewFor(state, { kind: "gm", name: "Caden" }, extras).timer, null);
  state = reduce(state, { type: "timer-start", minutes: 1 / 120 });
  await new Promise((resolve) => setTimeout(resolve, 700));
  const expired = viewFor(state, { kind: "player", playerId: id("Mina"), name: "Mina" }, extras);
  assert.equal(expired.timer.status, "expired");
  assert.equal(expired.phase, phase);
  assert.equal(state.winner || "", "");
  state = reduce(state, { type: "gm-kill", playerId: id("Cora") });
  const hidden = viewFor(state, { kind: "player", playerId: id("Mina"), name: "Mina" }, extras);
  assert.equal(hidden.recap, undefined);
  assert.equal(JSON.stringify(hidden).includes("GM kill"), false);
  assert.equal(linked(hidden, "Cora", "the-civic-luminary", "The Civic Luminary"), false);
  state = reduce(state, { type: "end-game", winner: "ashen", confirm: true });
  const recap = viewFor(state, { kind: "player", playerId: id("Mina"), name: "Mina" }, extras).recap;
  assert.equal(recap.result, "Ashen");
  assert.equal(recap.players.find((row) => row.name === "Cora").roleName, "The Civic Luminary");
  assert.equal(recap.players.find((row) => row.name === "Fern").roleId, "the-foresight-elder");
  assert.ok(recap.deaths.some((row) => row.name === "Cora" && row.how === "GM kill"));
  assert.ok(recap.segments.some((segment) => segment.lines.some((line) => line.includes("Cora died"))));

  const { port, close } = await start(0);
  try {
    const { gm, players } = await seated(port, ["Ava", "Ben", "Cara", "Dee", "Eli"]);
    const started = await gm({ type: "timer-start", minutes: 2 });
    assert.equal(started.status, 200, started.data.error || "");
    assert.equal(started.data.state.phase, "ashFall");
    assert.equal(started.data.state.recap, undefined);
    const seat = await call(port, "/api/state", { token: players[0].token });
    assert.equal(seat.data.recap, undefined);
    assert.equal(JSON.stringify(seat.data).includes('"recap"'), false);
    assert.equal(seat.data.timer.status, "running");
    assert.ok(Math.abs(seat.data.timer.remainingMs - started.data.state.timer.remainingMs) < 3000);
    const pausedLive = await gm({ type: "timer-pause" });
    assert.equal(pausedLive.data.state.phase, "ashFall");
    const moved = await gm({ type: "resolve" });
    assert.equal(moved.status, 200, moved.data.error || "");
    assert.equal(moved.data.state.timer, null);
    assert.notEqual(moved.data.state.phase, "ended");
    const denied = await call(port, "/api/action", { token: players[0].token, body: { type: "timer-start", minutes: 1 } });
    assert.equal(denied.status, 400);
    const ended = await gm({ type: "end-game", winner: "lumen", confirm: true });
    assert.equal(ended.data.state.recap.result, "Lumen");
    assert.ok(ended.data.state.recap.players.some((row) => row.roleName === "The Ashen Tyrant"));
    const playerEnded = await call(port, "/api/state", { token: players[1].token });
    assert.equal(playerEnded.data.recap.players.length, 5);
    assert.ok(playerEnded.data.recap.players.every((row) => row.roleId && row.alignment));
  } finally {
    await close();
  }
});

function assignedToSomeoneElse(node, names, selfName) {
  if (!node || typeof node !== "object") return false;
  if (node.name && node.name !== selfName && names.has(node.name) && (node.roleId || node.roleName)) return true;
  return Object.values(node).some((value) => assignedToSomeoneElse(value, names, selfName));
}

test("players can read all 26 roles during the game without learning who holds them", async () => {
  const { port, close } = await start(0);
  try {
    const { gmToken, players } = await seated(port, ["Ava", "Ben", "Cara", "Dee", "Eli"]);
    const gmCatalogue = (await call(port, "/api/state", { token: gmToken })).data;
    assert.equal(gmCatalogue.catalogue.length, 26);
    assert.equal(gmCatalogue.catalogue.some((role) => role.holder || role.playerId || role.inPlay || role.count), false);
    for (const player of players) {
      const view = (await call(port, "/api/state", { token: player.token })).data;
      assert.equal(view.phase, "ashFall");
      assert.equal(view.catalogue.length, 26);
      assert.ok(view.catalogue.every((role) => role.id && role.name && role.ability && role.short && role.team));
      assert.equal(new Set(view.catalogue.map((role) => role.id)).size, 26);
      assert.equal(view.catalogue.some((role) => role.holder || role.playerId || role.inPlay || role.count), false);
      assert.equal(JSON.stringify(view.seats).includes("roleId"), false);
      assert.equal(view.reveal, null);
      assert.equal(view.recap, undefined);
      const names = new Set(view.seats.map((seat) => seat.name));
      const { mindList, ...withoutMind } = view;
      assert.equal(assignedToSomeoneElse(withoutMind, names, view.you.name), false);
      if (view.you.roleId !== "the-ashen-mind") assert.equal(mindList, undefined);
    }
  } finally {
    await close();
  }
});

const dayExtras = { chats: [], statements: [], code: "DAY" };

function idOf(state, name) {
  return state.players.find((player) => player.name === name).id;
}

function openNight(seats, designDefaults = { D47: false }) {
  let state = applyForcedDeal({ ...blankState(), designDefaults }, seats);
  if (!state.dealt) throw new Error(state.log.map((line) => line.text).join(" | "));
  state = reduce({ ...state, holdWin: true }, { type: "start" });
  return state;
}

function toDay(state, dead = []) {
  for (const name of dead) state = reduce(state, { type: "gm-kill", playerId: idOf(state, name) });
  state = reduce(state, { type: "resolve" });
  assert.equal(state.phase, "lumination");
  return state;
}

function playerView(state, name) {
  const player = state.players.find((item) => item.name === name);
  return viewFor(state, { kind: "player", playerId: player.id, name }, dayExtras);
}

function gmView(state) {
  return viewFor(state, { kind: "gm", name: "Caden" }, dayExtras);
}

test("The Self Known can choose and submit a day question during Lumination", () => {
  let state = toDay(openNight([
    { name: "Know", roleId: "the-self-known" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
  ]));
  const item = playerView(state, "Know").menu.find((entry) => entry.ability === "question");
  assert.equal(item.kind, "question");
  assert.ok(item.targets.some((target) => target.name === "Tor"));
  state = reduce(state, { type: "submit", playerId: idOf(state, "Know"), ability: "question", targetId: idOf(state, "Tor"), roleId: "the-ashen-tyrant" });
  assert.ok(playerView(state, "Know").menu.some((entry) => entry.text === "Action submitted"));
  const gm = gmView(state);
  assert.match(gm.ashfallSummary.headline, /Day summary/);
  assert.ok(gm.nightActions.some((action) => action.plain.includes("Know") && /question/i.test(action.plain)));
  assert.equal(playerView(state, "Know").you.inbox.some((item) => /Yes|No/.test(item.text)), false);
  assert.throws(() => reduce(state, { type: "submit", playerId: idOf(state, "Know"), ability: "question", targetId: idOf(state, "Tor"), roleId: "the-ashen-tyrant" }), /Action submitted/);
  state = reduce(state, { type: "resolve" });
  assert.match(playerView(state, "Know").you.inbox.map((item) => item.text).join(" "), /Is Tor The Ashen Tyrant\? — Yes/);
});

test("Sunmark Shooter can choose and submit a day shot during Lumination", () => {
  let state = toDay(openNight([
    { name: "Sun", roleId: "sunmark-shooter" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
  ]));
  const item = playerView(state, "Sun").menu.find((entry) => entry.ability === "shot");
  assert.equal(item.kind, "target");
  assert.ok(item.targets.some((target) => target.name === "Tor"));
  state = reduce(state, { type: "submit", playerId: idOf(state, "Sun"), ability: "shot", targetId: idOf(state, "Tor") });
  assert.ok(playerView(state, "Sun").menu.some((entry) => entry.text === "Action submitted"));
  assert.ok(gmView(state).nightActions.some((action) => action.plain.includes("Sun") && action.plain.includes("shot") && action.plain.includes("Tor")));
  assert.equal(state.players.find((player) => player.name === "Tor").alive, true);
  assert.equal(playerView(state, "Sun").publicLog.some((line) => /shot/i.test(line.text)), false);
  assert.throws(() => reduce(state, { type: "submit", playerId: idOf(state, "Sun"), ability: "shot", targetId: idOf(state, "Ann") }), /Action submitted/);
  const waiting = gmView(state);
  assert.equal(waiting.dayProgress.received, 1);
  assert.ok(waiting.dayProgress.expected >= 1);
  state = reduce(state, { type: "resolve" });
  assert.equal(state.phase, "dawnAccord");
  assert.equal(state.players.find((player) => player.name === "Tor").alive, false);
  assert.ok(playerView(state, "Sun").publicLog.some((line) => line.text.includes("A Sunmark shot was declared at Tor")));
  assert.ok(playerView(state, "Ann").publicLog.some((line) => line.text.includes("Tor has died")));
  assert.match(playerView(state, "Sun").you.inbox.map((item) => item.text).join(" "), /Your shot hit Tor/);
});

test("The Necroreclaimer can choose and submit a day summon during Lumination", () => {
  let state = openNight([
    { name: "Nec", roleId: "the-necroreclaimer" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
  ]);
  state = toDay(state, ["Ann", "Ben"]);
  const item = playerView(state, "Nec").menu.find((entry) => entry.ability === "summon");
  assert.equal(item.kind, "targets2");
  assert.ok(item.targets.some((target) => target.name === "Ann"));
  state = reduce(state, { type: "submit", playerId: idOf(state, "Nec"), ability: "summon", targetId: idOf(state, "Ann"), targetId2: idOf(state, "Ben") });
  assert.ok(playerView(state, "Nec").menu.some((entry) => entry.text === "Action submitted"));
  assert.ok(gmView(state).nightActions.some((action) => /summon/i.test(action.plain) && action.plain.includes("Ann") && action.plain.includes("Ben")));
  assert.equal(state.summonedIds.includes(idOf(state, "Ann")), false);
  state = reduce(state, { type: "resolve" });
  assert.ok(state.summonedIds.includes(idOf(state, "Ann")) && state.summonedIds.includes(idOf(state, "Ben")));
});

test("The Red Scar can choose and submit a day kill during Lumination, including the first day", () => {
  assert.equal(freshTable().designDefaults.D47, false);
  const seats = [
    { name: "Red", roleId: "the-red-scar" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
  ];
  let state = toDay(openNight(seats));
  assert.equal(state.round, 1);
  const item = playerView(state, "Red").menu.find((entry) => entry.ability === "dayKill");
  assert.equal(item.id, "scar");
  assert.ok(item.targets.some((target) => target.name === "Ann"));
  state = reduce(state, { type: "submit", playerId: idOf(state, "Red"), ability: "dayKill", targetId: idOf(state, "Ann") });
  assert.equal(state.players.find((player) => player.name === "Red").charges, 0);
  const sheet = gmView(state);
  const action = sheet.nightActions.find((row) => row.plain.includes("secret day kill") && row.plain.includes("Ann"));
  assert.ok(action);
  assert.equal(JSON.stringify(playerView(state, "Ann")).includes("secret day kill"), false);
  state = reduce(state, { type: "edit-night", actionId: action.id, void: true });
  assert.equal(gmView(state).nightActions.find((row) => row.id === action.id).skip, true);
  state = reduce(state, { type: "edit-night", actionId: action.id, undo: true });
  assert.equal(state.players.find((player) => player.name === "Ann").alive, true);
  state = reduce(state, { type: "resolve" });
  assert.equal(state.players.find((player) => player.name === "Ann").alive, false);

  let blocked = toDay(openNight(seats, { D47: true }));
  const charges = blocked.players.find((player) => player.name === "Red").charges;
  blocked = reduce(blocked, { type: "submit", playerId: idOf(blocked, "Red"), ability: "dayKill", targetId: idOf(blocked, "Ann") });
  assert.equal(blocked.actions.some((row) => row.label.includes("Red Scar")), false);
  assert.equal(blocked.players.find((player) => player.name === "Red").charges, charges);
  assert.match(blocked.log.map((line) => line.text).join("\n"), /Not submitted/);
});

test("The Syndic can choose and submit day invites during Lumination", () => {
  let state = toDay(openNight([
    { name: "Syn", roleId: "the-syndic" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
  ]));
  const item = playerView(state, "Syn").menu.find((entry) => entry.ability === "invites");
  assert.equal(item.kind, "multi");
  assert.ok(item.targets.some((target) => target.name === "Ann"));
  state = reduce(state, { type: "submit", playerId: idOf(state, "Syn"), ability: "invites", ids: [idOf(state, "Ann")] });
  assert.ok(playerView(state, "Syn").menu.some((entry) => entry.text === "Action submitted"));
  assert.ok(gmView(state).nightActions.some((action) => action.plain.includes("Syn") && action.plain.includes("invited Ann")));
  assert.equal(playerView(state, "Ann").menu.some((entry) => entry.kind === "invite"), false);
  assert.throws(() => reduce(state, { type: "submit", playerId: idOf(state, "Syn"), ability: "invites", ids: [idOf(state, "Ben")] }), /Action submitted/);
  state = reduce(state, { type: "resolve" });
  assert.ok(playerView(state, "Ann").menu.some((entry) => entry.kind === "invite"));
});

test("The Echo Thief can submit a copied day ability during Lumination", () => {
  let state = toDay(openNight([
    { name: "Echo", roleId: "the-echo-thief" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Red", roleId: "the-red-scar" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
  ]));
  state = {
    ...state,
    echoCopyRoleId: "the-red-scar",
    players: state.players.map((player) => (player.name === "Echo" ? { ...player, charges: 1 } : player)),
  };
  const item = playerView(state, "Echo").menu.find((entry) => entry.ability === "dayKill");
  assert.ok(item);
  state = reduce(state, { type: "submit", playerId: idOf(state, "Echo"), ability: "dayKill", targetId: idOf(state, "Ann") });
  assert.ok(gmView(state).nightActions.some((action) => action.plain.includes("Echo") && action.plain.includes("secret day kill")));
  assert.ok(playerView(state, "Echo").menu.some((entry) => entry.text === "Action submitted"));
});

test("the GM sets the Paradox to full Ashen or full Lumen and the player, Mind list, and recap follow", () => {
  let state = applyForcedDeal(blankState(), [
    { name: "Ava", roleId: "the-luminary-paradox" },
    { name: "Ben", roleId: "the-ashen-tyrant" },
    { name: "Cara", roleId: "the-ashen-mind" },
    { name: "Dee", roleId: "voice-of-the-accord" },
    { name: "Eli", roleId: "the-lumen-guard" },
  ]);
  state = { ...state, holdWin: true };
  const para = () => state.players.find((player) => player.name === "Ava");
  assert.equal(playerView(state, "Ava").you.paradoxForm, "split");
  assert.match(playerView(state, "Ava").you.win, /split/);
  state = reduce(state, { type: "ash-touched", playerId: para().id });
  assert.equal(para().ashTouched, true);
  state = reduce(state, { type: "paradox-form", form: "ashen" });
  assert.equal(para().team, "Ashen");
  assert.equal(para().ashTouched, false);
  let view = playerView(state, "Ava");
  assert.equal(view.you.alignment, "Ashen");
  assert.match(view.you.ability, /full Ashen/);
  assert.match(view.you.win, /Win with the Ashen/);
  assert.ok(view.you.teammates.includes("Ben"));
  assert.equal(gmView(state).suggestedWinner, "ashen");
  state = reduce(state, { type: "gm-mire", playerId: para().id });
  assert.equal(Boolean(para().gmMire), false);
  state = reduce(state, { type: "ash-touched", playerId: para().id });
  assert.equal(para().ashTouched, false);
  state = reduce(state, { type: "start" });
  const kill = playerView(state, "Ava").menu.find((entry) => entry.ability === "kill");
  assert.ok(kill.targets.some((target) => target.name === "Dee"));
  state = reduce(state, { type: "submit", playerId: para().id, ability: "kill", targetId: idOf(state, "Dee") });
  assert.ok(gmView(state).nightActions.some((action) => /Paradox night kill/.test(action.plain) && action.plain.includes("Dee")));
  assert.match(playerView(state, "Cara").mindList.find((row) => row.name === "Ava").roleName, /full Ashen/);
  state = reduce(state, { type: "paradox-form", form: "lumen" });
  view = playerView(state, "Ava");
  assert.equal(view.you.alignment, "Lumen");
  assert.equal(view.you.paradoxForm, "lumen");
  assert.match(view.you.ability, /full Lumen/);
  assert.match(view.you.win, /Win with the Lumen/);
  assert.equal(view.menu.some((entry) => entry.ability === "kill"), false);
  assert.match(playerView(state, "Cara").mindList.find((row) => row.name === "Ava").roleName, /full Lumen/);
  assert.equal(gmView(state).suggestedWinner, null);
  state = reduce(state, { type: "paradox-form", form: "split" });
  assert.equal(playerView(state, "Ava").you.paradoxForm, "split");
  assert.equal(para().team, "Lumen");
  state = reduce(state, { type: "paradox-form", form: "ashen" });
  state = reduce(state, { type: "end-game", winner: "ashen", confirm: true });
  const recap = gmView(state).recap;
  assert.ok(recap.paradox.some((line) => line.includes("Ava") && line.includes("full Ashen")));
  assert.ok(recap.paradox.some((line) => line.includes("full Lumen")));
  assert.ok(recap.paradox.some((line) => line.includes("split")));
  assert.match(recap.players.find((row) => row.name === "Ava").roleName, /full Ashen/);
  assert.equal(recap.players.find((row) => row.name === "Ava").alignment, "Ashen");
});

test("a player can rejoin the same seat in any phase, and the GM sees who is connected", async () => {
  const { port, close } = await start(0);
  try {
    const created = await call(port, "/api/games", { body: { gmName: "Caden" } });
    const code = created.data.code;
    const join = (name) => call(port, `/api/games/${code}/join`, { body: { name } });
    const ava = await join("Ava");
    const again = await join("Ava");
    assert.equal(again.status, 200);
    assert.equal(again.data.token, ava.data.token);
    assert.equal(again.data.rejoined, true);
    for (const name of ["Ben", "Cara", "Dee", "Eli"]) assert.equal((await join(name)).status, 200);
    const gm = (body) => call(port, "/api/action", { token: created.data.gmToken, body });
    assert.equal((await call(port, "/api/state", { token: created.data.gmToken })).data.seats.length, 5);
    assert.equal((await gm({ type: "deal" })).status, 200);
    const before = (await call(port, "/api/state", { token: ava.data.token })).data;
    const roleId = before.you.roleId;
    assert.ok(roleId);
    assert.equal((await call(port, "/api/action", { token: ava.data.token, body: { type: "notes", text: "keep this" } })).status, 200);
    assert.equal((await gm({ type: "resolve" })).data.state.phase, "ashFall");
    assert.equal((await gm({ type: "timer-start", minutes: 2 })).data.state.timer.status, "running");
    const mid = await join("ava");
    assert.equal(mid.data.token, ava.data.token);
    const back = (await call(port, "/api/state", { token: ava.data.token })).data;
    assert.equal(back.you.roleId, roleId);
    assert.equal(back.you.alignment, before.you.alignment);
    assert.equal(back.you.notes, "keep this");
    assert.equal(back.phase, "ashFall");
    assert.equal(back.timer.status, "running");
    assert.equal(back.presence, undefined);
    const table = (await call(port, "/api/state", { token: created.data.gmToken })).data;
    assert.equal(table.players.length, 5);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(ava.data.token)}`);
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    const online = (await call(port, "/api/state", { token: created.data.gmToken })).data;
    assert.equal(online.presence.find((row) => row.name === "Ava").connected, true);
    assert.equal(online.presence.find((row) => row.name === "Ben").connected, false);
    const closed = new Promise((resolve) => ws.once("close", resolve));
    ws.close();
    await closed;
    const offline = (await call(port, "/api/state", { token: created.data.gmToken })).data;
    assert.equal(offline.presence.find((row) => row.name === "Ava").connected, false);
    const avaId = table.players.find((player) => player.name === "Ava").id;
    assert.equal((await gm({ type: "gm-kill", playerId: avaId })).status, 200);
    const dead = (await call(port, "/api/state", { token: ava.data.token })).data;
    assert.equal(dead.you.alive, false);
    assert.equal(dead.you.roleId, roleId);
    assert.equal((await gm({ type: "resolve" })).data.state.phase, "lumination");
    const later = await join("Ava");
    assert.equal(later.data.token, ava.data.token);
    const still = (await call(port, "/api/state", { token: later.data.token })).data;
    assert.equal(still.phase, "lumination");
    assert.equal(still.you.alive, false);
    assert.equal(still.you.roleId, roleId);
    assert.equal(still.you.notes, "keep this");
    assert.equal(still.timer, null);
    const stranger = await join("Nova");
    assert.equal(stranger.status, 400);
    const gmStill = await call(port, "/api/state", { token: created.data.gmToken });
    assert.equal(gmStill.status, 200);
    assert.equal(gmStill.data.kind, "gm");
    assert.equal(gmStill.data.players.length, 5);
  } finally {
    await close();
  }
});

test("the GM can reassign or swap roles until the first Ash Fall", () => {
  const extras = { chats: [], statements: [], code: "EDIT" };
  let state = applyForcedDeal(blankState(), [
    { name: "Mina", roleId: "the-ashen-mind" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Fern", roleId: "the-foresight-elder" },
    { name: "Vera", roleId: "voice-of-the-accord" },
    { name: "Cora", roleId: "the-civic-luminary" },
  ]);
  const id = (name) => state.players.find((player) => player.name === name).id;
  state = reduce(state, { type: "change-role", playerId: id("Vera"), roleId: "the-lumen-guard" });
  assert.equal(state.players.find((player) => player.name === "Vera").roleId, "the-lumen-guard");
  assert.equal(state.players.find((player) => player.name === "Vera").team, "Lumen");
  assert.equal(state.roleWarning, "");
  const vera = viewFor(state, { kind: "player", playerId: id("Vera"), name: "Vera" }, extras);
  assert.equal(vera.you.roleName, "The Lumen Guard");
  assert.equal(vera.you.alignment, "Lumen");
  assert.match(vera.you.ability, /Immune to everything except execution/);
  assert.equal(vera.roleChoices, undefined);
  assert.equal(vera.roleWarning, undefined);
  state = reduce(state, { type: "change-role", playerId: id("Vera"), roleId: "the-foresight-elder" });
  assert.equal(state.players.find((player) => player.name === "Vera").roleId, "the-foresight-elder");
  assert.equal(state.players.find((player) => player.name === "Fern").roleId, "the-lumen-guard");
  assert.equal(state.players.find((player) => player.name === "Fern").team, "Lumen");
  const mind = viewFor(state, { kind: "player", playerId: id("Mina"), name: "Mina" }, extras);
  assert.equal(mind.mindList.find((row) => row.name === "Fern").roleId, "the-lumen-guard");
  assert.notEqual(mind.mindList.find((row) => row.name === "Vera").roleId, "the-foresight-elder");
  assert.equal(mind.mindList.find((row) => row.name === "Vera").roleName.includes("Foresight"), false);
  state = reduce(state, { type: "change-role", playerId: id("Tor"), roleId: "the-self-known" });
  assert.equal(state.players.find((player) => player.name === "Tor").roleId, "the-self-known");
  assert.match(state.roleWarning, /No Ashen Tyrant/);
  const gm = viewFor(state, { kind: "gm", name: "Caden" }, extras);
  assert.equal(gm.roleEdit, true);
  assert.match(gm.roleWarning, /No Ashen Tyrant/);
  assert.equal(gm.roleChoices.length, 26);
  assert.equal(gm.roleChoices.find((role) => role.id === "the-lumen-guard").dealt, true);
  assert.equal(gm.roleChoices.find((role) => role.id === "the-red-scar").dealt, false);
  state = reduce(state, { type: "start" });
  assert.equal(viewFor(state, { kind: "gm", name: "Caden" }, extras).roleEdit, false);
  assert.throws(() => reduce(state, { type: "change-role", playerId: id("Tor"), roleId: "the-ashen-tyrant" }), /first Ash Fall/);

  const lumen = ROLES.filter((role) => role.team === "Lumen").map((role) => role.id);
  const seats = [
    { name: "P1", roleId: "the-ashen-tyrant" },
    { name: "P2", roleId: "the-ashen-mind" },
    { name: "P3", roleId: "the-ashen-mirebane" },
    { name: "P4", roleId: "the-red-scar" },
    ...lumen.slice(0, 12).map((roleId, index) => ({ name: "L" + index, roleId })),
  ];
  let wide = applyForcedDeal(blankState(), seats);
  wide = reduce(wide, { type: "change-role", playerId: wide.players.find((player) => player.name === "P4").id, roleId: lumen[12] });
  assert.equal(wide.players.find((player) => player.name === "P4").team, "Lumen");
  assert.match(wide.roleWarning, /exactly 4 Ashen/);
  assert.equal(wide.players.filter((player) => player.team === "Ashen").length, 3);
});

test("ability uses come from charged roles, and a spent use says when it returns", () => {
  let state = applyForcedDeal({ ...blankState(), designDefaults: { D47: false } }, [
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Red", roleId: "the-red-scar" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
  ]);
  const extras = { chats: [], statements: [], code: "USE" };
  const id = (name) => state.players.find((player) => player.name === name).id;
  const tor = viewFor(state, { kind: "player", playerId: id("Tor"), name: "Tor" }, extras);
  const red = viewFor(state, { kind: "player", playerId: id("Red"), name: "Red" }, extras);
  assert.equal(tor.you.abilityUse.text, "unlimited");
  assert.equal(red.you.abilityUse.text, "1 use left");
  const gm = viewFor(state, { kind: "gm", name: "Caden" }, extras);
  assert.equal(gm.players.find((player) => player.name === "Red").abilityUse.text, "1 use left");
  state = reduce(state, { type: "start" });
  state = reduce(state, { type: "resolve" });
  state = reduce(state, { type: "submit", playerId: id("Red"), ability: "dayKill", targetId: id("Ann") });
  const spent = viewFor(state, { kind: "player", playerId: id("Red"), name: "Red" }, extras);
  assert.match(spent.you.abilityUse.text, /ready again after \d+ more deaths/);
});

test("the GM checklist lists submitted and waiting actions and never reaches a player", () => {
  const extras = { chats: [], statements: [], code: "LIST" };
  let state = applyForcedDeal({ ...blankState(), designDefaults: { D47: false } }, [
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Red", roleId: "the-red-scar" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
  ]);
  const id = (name) => state.players.find((player) => player.name === name).id;
  state = reduce(state, { type: "start" });
  state = reduce(state, { type: "submit", playerId: id("Tor"), ability: "kill", targetId: id("Ann") });
  let gm = viewFor(state, { kind: "gm", name: "Caden" }, extras);
  const submitted = gm.checklist.rows.filter((row) => row.playerName === "Tor" && row.status === "submitted");
  assert.equal(submitted.length, 1);
  assert.match(submitted[0].text, /Ann/);
  assert.ok(gm.checklist.rows.some((row) => row.status === "waiting"));
  assert.ok(gm.checklist.reminders.some((item) => item.text.includes("Resolve the night")));
  const hidden = viewFor(state, { kind: "player", playerId: id("Ann"), name: "Ann" }, extras);
  assert.equal(hidden.checklist, undefined);
  assert.equal(JSON.stringify(hidden).includes("Resolve the night"), false);
  state = reduce(state, { type: "submit", playerId: id("Tor"), ability: "kill", targetId: id("Ben") });
  gm = viewFor(state, { kind: "gm", name: "Caden" }, extras);
  const replaced = gm.checklist.rows.filter((row) => row.playerName === "Tor" && row.status === "submitted");
  assert.equal(replaced.length, 1);
  assert.match(replaced[0].text, /Ben/);
  assert.equal(state.players.every((player) => player.alive), true);
  state = reduce(state, { type: "resolve" });
  gm = viewFor(state, { kind: "gm", name: "Caden" }, extras);
  assert.equal(gm.checklist.phase, "lumination");
  assert.ok(gm.checklist.rows.some((row) => row.playerName === "Red" && row.status === "waiting"));
  assert.ok(gm.checklist.reminders.some((item) => item.text.includes("Dawn Accord")));
});

test("vote progress is a count, and finished games stay on the GM history", async () => {
  const { port, close } = await start(0);
  try {
    const { code, gmToken, gm, players } = await seated(port, ["Ava", "Ben", "Cara", "Dee", "Eli"]);
    await gm({ type: "resolve" });
    const day = await gm({ type: "resolve" });
    assert.equal(day.data.state.phase, "dawnAccord");
    assert.equal(day.data.state.voteProgress.voted, 0);
    assert.equal(day.data.state.voteProgress.eligible, 5);
    const voter = players[0];
    const menu = (await call(port, "/api/state", { token: voter.token })).data.menu.find((item) => item.id === "nomination");
    await call(port, "/api/action", { token: voter.token, body: { type: "submit", kind: "nomination", targetId: menu.targets[0].id } });
    const voted = await call(port, "/api/action", { token: voter.token, body: { type: "vote", choice: "skip" } });
    assert.equal(voted.status, 200, voted.data.error || "");
    const playerView = voted.data.state;
    assert.equal(playerView.voteProgress.voted, 1);
    assert.equal(playerView.voteProgress.eligible, 5);
    assert.equal(playerView.votes, undefined);
    assert.equal(playerView.history, undefined);
    assert.equal(JSON.stringify(playerView.voteProgress).includes("Ava"), false);
    const gmView = (await call(port, "/api/state", { token: gmToken })).data;
    assert.equal(gmView.voteProgress.voted, 1);
    const ended = await gm({ type: "end-game", winner: "lumen", confirm: true });
    assert.equal(ended.data.state.history.length, 1);
    assert.equal(ended.data.state.history[0].winner, "lumen");
    assert.equal(ended.data.state.history[0].players.length, 5);
    assert.equal(ended.data.state.history[0].gmToken, undefined);
    const hidden = (await call(port, "/api/state", { token: players[1].token })).data;
    assert.equal(hidden.history, undefined);
  } finally {
    await close();
  }
});

test("the Red Scar day kill resolves before a Sunmark shot on the same player", () => {
  let state = toDay(openNight([
    { name: "Sun", roleId: "sunmark-shooter" },
    { name: "Red", roleId: "the-red-scar" },
    { name: "Mab", roleId: "the-ashen-mirebane" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Ann", roleId: "voice-of-the-accord" },
  ]));
  state = reduce(state, { type: "submit", playerId: idOf(state, "Sun"), ability: "shot", targetId: idOf(state, "Mab") });
  state = reduce(state, { type: "submit", playerId: idOf(state, "Red"), ability: "dayKill", targetId: idOf(state, "Mab") });
  assert.equal(state.players.find((player) => player.name === "Mab").alive, true);
  state = reduce(state, { type: "resolve" });
  const texts = state.log.map((line) => line.text);
  const killAt = texts.findIndex((text) => text.includes("Mab has died (a secret day kill)"));
  const shotAt = texts.findIndex((text) => text.includes("A Sunmark shot was declared at Mab"));
  assert.ok(killAt >= 0 && shotAt >= 0 && shotAt < killAt);
  assert.equal(texts.some((text) => text.includes("has died (a Sunmark shot)")), false);
  assert.equal(state.players.find((player) => player.name === "Mab").alive, false);
  assert.match(playerView(state, "Red").you.inbox.map((item) => item.text).join(" "), /Your day kill landed/);
  assert.match(playerView(state, "Sun").you.inbox.map((item) => item.text).join(" "), /Your shot did not kill/);
  assert.ok(playerView(state, "Ann").publicLog.some((line) => line.text === "The shot did not kill."));
});

test("a day resolve applies what is in and still opens the Dawn Accord when someone has not submitted", () => {
  let state = toDay(openNight([
    { name: "Sun", roleId: "sunmark-shooter" },
    { name: "Know", roleId: "the-self-known" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
  ]));
  state = reduce(state, { type: "submit", playerId: idOf(state, "Sun"), ability: "shot", targetId: idOf(state, "Tor") });
  const waiting = gmView(state);
  assert.equal(waiting.dayProgress.received, 1);
  assert.equal(waiting.dayProgress.expected, 2);
  assert.equal(state.players.find((player) => player.name === "Tor").alive, true);
  state = reduce(state, { type: "resolve" });
  assert.equal(state.phase, "dawnAccord");
  assert.equal(state.players.find((player) => player.name === "Tor").alive, false);
  assert.equal(playerView(state, "Know").you.inbox.some((item) => /Yes|No/.test(item.text)), false);
});

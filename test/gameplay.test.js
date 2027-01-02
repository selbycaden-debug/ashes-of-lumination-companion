import assert from "node:assert/strict";
import test from "node:test";
import { start } from "../server/index.js";
import { reduce, viewFor } from "../server/table.mjs";
import { applyForcedDeal, blankState } from "../sim/dist/engine.js";

function idOf(state, name) {
  return state.players.find((player) => player.name === name).id;
}

function playerView(state, name, chats = []) {
  const player = state.players.find((item) => item.name === name);
  return viewFor(state, { kind: "player", playerId: player.id, name }, { chats, statements: [], code: "PLAY" });
}

function gmView(state, chats = []) {
  return viewFor(state, { kind: "gm", name: "Caden" }, { chats, statements: [], code: "PLAY" });
}

function openDay(seats) {
  let state = applyForcedDeal({ ...blankState(), holdWin: true, designDefaults: { D47: false } }, seats);
  state = reduce({ ...state, holdWin: true }, { type: "start" });
  state = reduce(state, { type: "resolve" });
  assert.equal(state.phase, "lumination");
  return state;
}

test("the Red Scar day kill lands before a Sunmark shot on the same player", () => {
  let state = openDay([
    { name: "Shot", roleId: "sunmark-shooter" },
    { name: "Scar", roleId: "the-red-scar" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
  ]);
  state = reduce(state, { type: "submit", playerId: idOf(state, "Shot"), ability: "shot", targetId: idOf(state, "Tor") });
  state = reduce(state, { type: "submit", playerId: idOf(state, "Scar"), ability: "dayKill", targetId: idOf(state, "Tor") });
  state = reduce(state, { type: "resolve" });
  assert.equal(state.players.find((player) => player.name === "Tor").alive, false);
  const log = state.log.map((line) => line.text).join("\n");
  assert.match(log, /Tor has died \(a secret day kill\)/);
  assert.match(log, /already dead/);
  assert.doesNotMatch(log, /Tor has died \(a Sunmark shot\)/);
});

test("the Self Known still gets the day's answer if the Red Scar kills the asker", () => {
  let state = openDay([
    { name: "Known", roleId: "the-self-known" },
    { name: "Scar", roleId: "the-red-scar" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
  ]);
  state = reduce(state, {
    type: "submit",
    playerId: idOf(state, "Known"),
    ability: "question",
    targetId: idOf(state, "Tor"),
    roleId: "the-ashen-tyrant",
  });
  state = reduce(state, { type: "submit", playerId: idOf(state, "Scar"), ability: "dayKill", targetId: idOf(state, "Known") });
  state = reduce(state, { type: "resolve" });
  assert.equal(state.players.find((player) => player.name === "Known").alive, false);
  const answer = (state.results || []).find((row) => row.playerId === idOf(state, "Known") && /Is Tor The Ashen Tyrant\? — Yes\./.test(row.text));
  assert.ok(answer, JSON.stringify(state.results));
  const log = state.log.map((line) => line.text);
  const answerAt = log.findIndex((line) => line.includes("GM answered The Self Known"));
  const killAt = log.findIndex((line) => line.includes("Known has died"));
  assert.ok(answerAt >= 0 && killAt >= 0 && answerAt > killAt, log.join("\n"));
});

test("voting stays closed until nominations are locked, and the public vote record survives the next Ash Fall", () => {
  let state = openDay([
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
    { name: "Dee", roleId: "the-ashen-tyrant" },
    { name: "Eli", roleId: "the-red-scar" },
  ]);
  state = reduce(state, { type: "resolve" });
  assert.equal(state.phase, "dawnAccord");
  assert.throws(() => reduce(state, { type: "vote", playerId: idOf(state, "Ann"), choice: "skip" }), /Voting opens after nominations close/);
  for (const name of ["Ann", "Ben", "Cara", "Dee", "Eli"]) {
    state = reduce(state, { type: "submit", playerId: idOf(state, name), kind: "nomination", targetId: idOf(state, "Dee") });
  }
  assert.match((state.publicNotices || []).join(" "), /Ann → Dee/);
  state = reduce(state, { type: "close-nominations" });
  assert.equal(state.ballotLocked, true);
  for (const name of ["Ann", "Ben", "Cara"]) {
    state = reduce(state, { type: "vote", playerId: idOf(state, name), choice: idOf(state, "Dee") });
  }
  state = reduce(state, { type: "vote", playerId: idOf(state, "Dee"), choice: "skip" });
  state = reduce(state, { type: "vote", playerId: idOf(state, "Eli"), choice: "skip" });
  state = reduce(state, { type: "resolve" });
  assert.equal(state.phase, "ashFall");
  const log = playerView(state, "Ann").publicLog.map((line) => line.text).join(" ");
  assert.match(log, /Votes:/);
  assert.match(log, /Ann → Dee/);
  assert.match(log, /Dee was executed/);
  assert.doesNotMatch(log, /Nobody died tonight/);
});

test("an executed Sunmark Shooter pauses for a last shot before Ash Fall", () => {
  let state = openDay([
    { name: "Shot", roleId: "sunmark-shooter" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
  ]);
  state = reduce(state, { type: "resolve" });
  for (const name of ["Shot", "Tor", "Ann", "Ben", "Cara"]) {
    state = reduce(state, { type: "submit", playerId: idOf(state, name), kind: "nomination", targetId: idOf(state, "Shot") });
  }
  state = reduce(state, { type: "close-nominations" });
  for (const name of ["Tor", "Ann", "Ben", "Cara"]) {
    state = reduce(state, { type: "vote", playerId: idOf(state, name), choice: idOf(state, "Shot") });
  }
  state = reduce(state, { type: "vote", playerId: idOf(state, "Shot"), choice: "skip" });
  state = reduce(state, { type: "resolve" });
  assert.equal(state.phase, "dawnAccord");
  assert.equal(state.lastShotWindow, true);
  assert.equal(state.players.find((player) => player.name === "Shot").alive, false);
  const menu = playerView(state, "Shot").menu;
  assert.ok(menu.some((item) => item.ability === "lastShot"));
  state = reduce(state, { type: "submit", playerId: idOf(state, "Shot"), ability: "lastShot", targetId: idOf(state, "Tor") });
  assert.equal(state.players.find((player) => player.name === "Tor").alive, false);
  state = reduce(state, { type: "resolve" });
  assert.equal(state.phase, "ashFall");
});

test("summon chat is visible to the Necroreclaimer, the summoned players, and the GM", async () => {
  const { port, close } = await start(0);
  try {
    const created = await fetch(`http://127.0.0.1:${port}/api/games`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ gmName: "Caden" }),
    }).then((res) => res.json());
    const seats = [];
    for (const name of ["Nec", "Ann", "Ben", "Tor", "Cara"]) {
      const joined = await fetch(`http://127.0.0.1:${port}/api/games/${created.code}/join`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      }).then((res) => res.json());
      seats.push({ name, token: joined.token });
    }
    const gm = (body) => fetch(`http://127.0.0.1:${port}/api/action`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${created.gmToken}` },
      body: JSON.stringify(body),
    }).then(async (res) => ({ status: res.status, data: await res.json() }));
    const act = (token, body) => fetch(`http://127.0.0.1:${port}/api/action`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }).then(async (res) => ({ status: res.status, data: await res.json() }));
    assert.equal((await gm({ type: "deal" })).status, 200);
    const setup = (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { authorization: `Bearer ${created.gmToken}` } }).then((res) => res.json()));
    const wanted = { Nec: "the-necroreclaimer", Ann: "voice-of-the-accord", Ben: "the-lumen-guard", Tor: "the-ashen-tyrant", Cara: "the-foresight-elder" };
    for (const player of setup.players) {
      if (player.roleId !== wanted[player.name]) {
        assert.equal((await gm({ type: "change-role", playerId: player.id, roleId: wanted[player.name] })).status, 200);
      }
    }
    assert.equal((await gm({ type: "resolve" })).data.state.phase, "ashFall");
    const night = (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { authorization: `Bearer ${created.gmToken}` } }).then((res) => res.json()));
    assert.equal((await gm({ type: "gm-kill", playerId: night.players.find((p) => p.name === "Ann").id })).status, 200);
    assert.equal((await gm({ type: "gm-kill", playerId: night.players.find((p) => p.name === "Ben").id })).status, 200);
    assert.equal((await gm({ type: "resolve" })).data.state.phase, "lumination");
    const day = (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { authorization: `Bearer ${created.gmToken}` } }).then((res) => res.json()));
    const nec = seats.find((seat) => seat.name === "Nec");
    const early = await act(nec.token, { type: "chat", channel: "summon", text: "Too early" });
    assert.equal(early.status, 400);
    assert.equal((await act(nec.token, {
      type: "submit",
      ability: "summon",
      targetId: day.players.find((p) => p.name === "Ann").id,
      targetId2: day.players.find((p) => p.name === "Ben").id,
    })).status, 200);
    const queued = await act(nec.token, { type: "chat", channel: "summon", text: "Still too early" });
    assert.equal(queued.status, 400);
    assert.equal((await gm({ type: "resolve" })).data.state.phase, "dawnAccord");
    const sent = await act(nec.token, { type: "chat", channel: "summon", text: "Is Tor Ashen?" });
    assert.equal(sent.status, 200, sent.data.error || "");
    const ann = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { authorization: `Bearer ${seats.find((s) => s.name === "Ann").token}` } }).then((res) => res.json());
    const cara = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { authorization: `Bearer ${seats.find((s) => s.name === "Cara").token}` } }).then((res) => res.json());
    const gmState = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { authorization: `Bearer ${created.gmToken}` } }).then((res) => res.json());
    assert.equal(ann.summonChat, true);
    assert.equal((ann.chats || []).some((row) => row.channel === "summon" && row.text === "Is Tor Ashen?"), true);
    assert.equal((ann.chats || []).some((row) => /Too early|Still too early/.test(row.text)), false);
    assert.equal((cara.chats || []).some((row) => row.channel === "summon"), false);
    assert.equal((gmState.chats || []).some((row) => row.channel === "summon" && row.text === "Is Tor Ashen?" && row.round === gmState.round), true);
    const living = ["Nec", "Tor", "Cara"];
    for (const name of living) {
      const seat = seats.find((item) => item.name === name);
      const view = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { authorization: `Bearer ${seat.token}` } }).then((res) => res.json());
      const other = view.seats.find((person) => person.alive && person.name !== name) || view.seats.find((person) => person.alive);
      await act(seat.token, { type: "submit", kind: "nomination", targetId: other.id });
    }
    assert.equal((await gm({ type: "close-nominations" })).status, 200);
    for (const name of living) {
      const seat = seats.find((item) => item.name === name);
      assert.equal((await act(seat.token, { type: "vote", choice: "skip" })).status, 200);
    }
    const after = await gm({ type: "resolve", confirmClose: true });
    assert.equal(after.status, 200, after.data.error || "");
    const necAfter = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { authorization: `Bearer ${nec.token}` } }).then((res) => res.json());
    const annAfter = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { authorization: `Bearer ${seats.find((s) => s.name === "Ann").token}` } }).then((res) => res.json());
    const gmAfter = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { authorization: `Bearer ${created.gmToken}` } }).then((res) => res.json());
    assert.equal((necAfter.chats || []).some((row) => row.channel === "summon"), false);
    assert.equal((annAfter.chats || []).some((row) => row.channel === "summon"), false);
    assert.equal((gmAfter.chats || []).some((row) => row.channel === "summon" && row.text === "Is Tor Ashen?"), true);
    const late = await act(nec.token, { type: "chat", channel: "summon", text: "After the summon" });
    assert.equal(late.status, 400);
  } finally {
    await close();
  }
});

test("player-facing text uses The Ashen Tyrant and drops draft notes", () => {
  const state = applyForcedDeal(blankState(), [
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
    { name: "Dee", roleId: "the-ashen-tyrant" },
    { name: "Eli", roleId: "the-red-scar" },
  ]);
  const view = playerView(state, "Ann");
  const text = JSON.stringify(view.catalogue || view.rulebook || {});
  assert.match(view.rulebook.headline, /The Ashen Tyrant/);
  assert.doesNotMatch(text, /OPEN question|team chat|placeholder — Ahsoka|5-player rule|old app spec|this prototype/);
  const eye = openDay([
    { name: "Eye", roleId: "the-watching-eye" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
  ]);
  let night = applyForcedDeal({ ...blankState(), holdWin: true }, [
    { name: "Eye", roleId: "the-watching-eye" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
  ]);
  night = reduce({ ...night, holdWin: true }, { type: "start" });
  const label = playerView(night, "Eye").menu.find((item) => item.ability === "check");
  assert.equal(label.label, "Check for the Ash Touched player");
  assert.equal(eye.phase, "lumination");
  assert.equal(gmView(night).reminders.join(" ").includes("placeholder"), false);
});

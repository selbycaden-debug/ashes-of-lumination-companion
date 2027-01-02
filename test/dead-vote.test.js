import assert from "node:assert/strict";
import test from "node:test";
import { start } from "../server/index.js";
import { reduce, viewFor } from "../server/table.mjs";
import { applyForcedDeal, blankState, startRound, voteWeight } from "../sim/dist/engine.js";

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

function idOf(state, name) {
  return state.players.find((player) => player.name === name).id;
}

function playerView(state, name) {
  const player = state.players.find((item) => item.name === name);
  return viewFor(state, { kind: "player", playerId: player.id, name }, { chats: [], statements: [], code: "DEAD" });
}

function gmView(state) {
  return viewFor(state, { kind: "gm", name: "Caden" }, { chats: [], statements: [], code: "DEAD" });
}

function toDawn(seats, dead = []) {
  let state = applyForcedDeal({ ...blankState(), holdWin: true, designDefaults: { D47: false } }, seats);
  state = reduce({ ...state, holdWin: true }, { type: "start" });
  for (const name of dead) state = reduce(state, { type: "gm-kill", playerId: idOf(state, name) });
  state = reduce(state, { type: "resolve" });
  state = reduce(state, { type: "resolve" });
  assert.equal(state.phase, "dawnAccord");
  return state;
}

const FIVE = [
  { name: "Ann", roleId: "voice-of-the-accord" },
  { name: "Ben", roleId: "the-lumen-guard" },
  { name: "Cara", roleId: "the-foresight-elder" },
  { name: "Dee", roleId: "the-ashen-tyrant" },
  { name: "Eli", roleId: "the-red-scar" },
];

test("a dead player sees Vote and Save, cannot nominate, and a save keeps the vote for later", () => {
  let state = toDawn(FIVE, ["Ann"]);
  const beforeClose = playerView(state, "Ann").menu;
  assert.equal(beforeClose.some((item) => item.kind === "vote"), false);
  assert.equal(beforeClose.some((item) => (item.targets || []).some((target) => target.id === "SAVE" || target.id === "skip")), false);
  for (const name of ["Ben", "Cara", "Dee", "Eli"]) {
    state = reduce(state, { type: "submit", playerId: idOf(state, name), kind: "nomination", targetId: idOf(state, "Dee") });
  }
  assert.equal(playerView(state, "Ann").menu.some((item) => item.kind === "vote"), false);
  state = reduce(state, { type: "close-nominations" });
  const menu = playerView(state, "Ann").menu;
  assert.equal(menu.some((item) => item.id === "nomination"), false);
  const vote = menu.find((item) => item.id === "vote");
  assert.equal(vote.kind, "vote");
  assert.ok(vote.targets.some((target) => target.id === "SAVE"));
  assert.ok(vote.targets.some((target) => target.id === "skip"));
  assert.ok(vote.targets.some((target) => target.id !== "SAVE" && target.id !== "skip"));
  assert.throws(() => reduce(state, { type: "submit", playerId: idOf(state, "Ann"), kind: "nomination", targetId: idOf(state, "Ben") }), /cannot nominate|Nominations are closed/);
  assert.deepEqual(gmView(state).pendingDeadVotes, ["Ann"]);
  assert.throws(() => reduce(state, { type: "resolve", execute: "NO_EXEC" }), /Waiting on votes:.*Ann/);

  state = reduce(state, { type: "vote", playerId: idOf(state, "Ann"), choice: "SAVE" });
  assert.equal(state.players.find((player) => player.name === "Ann").finalVoteAvailable, true);
  assert.deepEqual(gmView(state).pendingDeadVotes, []);
  assert.throws(() => reduce(state, { type: "vote", playerId: idOf(state, "Ann"), choice: state.nominees[0] }), /Vote submitted/);
  assert.throws(() => reduce(state, { type: "resolve", execute: "NO_EXEC" }), /Waiting on votes/);
  for (const name of ["Ben", "Cara", "Dee", "Eli"]) state = reduce(state, { type: "vote", playerId: idOf(state, name), choice: "skip" });
  state = reduce(state, { type: "resolve", execute: "NO_EXEC" });
  assert.equal(state.players.find((player) => player.name === "Ann").finalVoteAvailable, true);

  state = reduce(state, { type: "resolve" });
  state = reduce(state, { type: "resolve" });
  assert.equal(state.phase, "dawnAccord");
  state = reduce(state, { type: "close-nominations" });
  assert.ok(playerView(state, "Ann").menu.some((item) => item.id === "vote" && item.kind === "vote"));
  state = reduce(state, { type: "vote", playerId: idOf(state, "Ann"), choice: "skip" });
  assert.equal(state.players.find((player) => player.name === "Ann").finalVoteAvailable, true);
  assert.equal(voteWeight(state, state.players.find((player) => player.name === "Ann")), 0);
});

test("only the first 3 dead votes count, a later vote is not spent, and a dead Voice weighs 1", () => {
  const seats = [
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
    { name: "Dee", roleId: "the-ashen-tyrant" },
    { name: "Eli", roleId: "the-red-scar" },
    { name: "Fay", roleId: "the-lumen-bearer" },
    { name: "Gus", roleId: "the-vitality-overseer" },
  ];
  let state = toDawn(seats, ["Ann", "Ben", "Cara", "Fay"]);
  const target = state.nominees.find((id) => id !== "NO_EXEC") || "NO_EXEC";
  for (const name of ["Ben", "Cara", "Dee", "Eli", "Gus"]) {
    if (state.players.find((player) => player.name === name).alive) {
      state = reduce(state, { type: "submit", playerId: idOf(state, name), kind: "nomination", targetId: idOf(state, "Dee") });
    }
  }
  state = reduce(state, { type: "close-nominations" });
  state = reduce(state, { type: "vote", playerId: idOf(state, "Ann"), choice: target === "NO_EXEC" ? "NO_EXEC" : target });
  assert.equal(voteWeight(state, state.players.find((player) => player.name === "Ann")), 1);
  state = reduce(state, { type: "vote", playerId: idOf(state, "Ben"), choice: target === "NO_EXEC" ? "NO_EXEC" : target });
  state = reduce(state, { type: "vote", playerId: idOf(state, "Cara"), choice: target === "NO_EXEC" ? "NO_EXEC" : target });
  assert.throws(
    () => reduce(state, { type: "vote", playerId: idOf(state, "Fay"), choice: target === "NO_EXEC" ? "NO_EXEC" : target }),
    /Max votes reached/,
  );
  assert.equal(state.players.find((player) => player.name === "Fay").finalVoteAvailable, true);
  assert.equal((state.votes || {})[idOf(state, "Fay")], undefined);
  assert.deepEqual(gmView(state).pendingDeadVotes, ["Fay"]);
  state = reduce(state, { type: "vote", playerId: idOf(state, "Fay"), choice: "skip" });
  assert.equal(state.players.find((player) => player.name === "Fay").finalVoteAvailable, true);
  for (const name of ["Dee", "Eli", "Gus"]) {
    state = reduce(state, { type: "vote", playerId: idOf(state, name), choice: "skip" });
  }
  state = reduce(state, { type: "resolve", execute: "NO_EXEC" });
  assert.equal(state.players.find((player) => player.name === "Ann").finalVoteAvailable, false);
  assert.equal(state.players.find((player) => player.name === "Fay").finalVoteAvailable, true);
});

test("a counted dead vote is final and is spent after the Accord", () => {
  let state = toDawn(FIVE, ["Ann"]);
  for (const name of ["Ben", "Cara", "Dee", "Eli"]) {
    state = reduce(state, { type: "submit", playerId: idOf(state, name), kind: "nomination", targetId: idOf(state, "Dee") });
  }
  state = reduce(state, { type: "close-nominations" });
  const target = (state.nominees || []).find(Boolean);
  state = reduce(state, { type: "vote", playerId: idOf(state, "Ann"), choice: target });
  assert.throws(() => reduce(state, { type: "vote", playerId: idOf(state, "Ann"), choice: "SAVE" }), /Vote submitted/);
  for (const name of ["Ben", "Cara", "Dee", "Eli"]) {
    state = reduce(state, { type: "vote", playerId: idOf(state, name), choice: "skip" });
  }
  state = reduce(state, { type: "resolve", execute: "NO_EXEC" });
  assert.equal(state.players.find((player) => player.name === "Ann").finalVoteAvailable, false);
  state = reduce(state, { type: "resolve" });
  state = reduce(state, { type: "resolve" });
  assert.equal(playerView(state, "Ann").menu.some((item) => item.id === "vote"), false);
});

test("Necroreclaimer summon votes do not use a dead-vote slot", () => {
  const seats = [
    { name: "Nec", roleId: "the-necroreclaimer" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
    { name: "Dee", roleId: "the-ashen-tyrant" },
    { name: "Eli", roleId: "the-red-scar" },
    { name: "Fay", roleId: "the-lumen-bearer" },
  ];
  let state = applyForcedDeal({ ...blankState(), holdWin: true, designDefaults: { D47: false } }, seats);
  state = reduce({ ...state, holdWin: true }, { type: "start" });
  for (const name of ["Ann", "Ben"]) state = reduce(state, { type: "gm-kill", playerId: idOf(state, name) });
  state = reduce(state, { type: "resolve" });
  state = reduce(state, { type: "submit", playerId: idOf(state, "Nec"), ability: "summon", targetId: idOf(state, "Ann"), targetId2: idOf(state, "Ben") });
  state = reduce(state, { type: "resolve" });
  assert.equal(state.phase, "dawnAccord");
  assert.deepEqual(state.summonedIds.slice().sort(), [idOf(state, "Ann"), idOf(state, "Ben")].sort());
  for (const name of ["Cara", "Dee", "Eli", "Fay", "Nec"]) {
    state = reduce(state, { type: "submit", playerId: idOf(state, name), kind: "nomination", targetId: idOf(state, "Dee") });
  }
  state = reduce(state, { type: "close-nominations" });
  const target = state.nominees.find((id) => id !== "NO_EXEC") || "NO_EXEC";
  state = reduce(state, { type: "vote", playerId: idOf(state, "Nec"), choice: target });
  assert.equal(voteWeight(state, state.players.find((player) => player.name === "Nec")), 3);
  assert.equal(state.players.find((player) => player.name === "Ann").finalVoteAvailable, true);
  assert.equal(state.players.find((player) => player.name === "Ben").finalVoteAvailable, true);
  assert.equal(playerView(state, "Ann").menu.some((item) => item.kind === "vote"), false);
  assert.throws(() => reduce(state, { type: "vote", playerId: idOf(state, "Ann"), choice: target }), /summoned/);
  for (const name of ["Cara", "Dee", "Eli", "Fay"]) {
    state = reduce(state, { type: "vote", playerId: idOf(state, name), choice: "skip" });
  }
  assert.equal((gmView(state).pendingDeadVotes || []).length, 0);
  state = reduce(state, { type: "resolve", execute: "NO_EXEC" });
  assert.equal(state.players.find((player) => player.name === "Ann").finalVoteAvailable, true);
});

test("a dead Ashen player keeps the final vote and roles stay hidden", () => {
  let state = toDawn(FIVE, ["Dee"]);
  const view = playerView(state, "Ben");
  assert.equal(view.reveal, null);
  assert.equal(JSON.stringify(view.seats).includes("roleId"), false);
  state = reduce(state, { type: "close-nominations" });
  const menu = playerView(state, "Dee").menu.find((item) => item.id === "vote");
  assert.equal(menu.kind, "vote");
  assert.ok(menu.targets.some((target) => target.id === "SAVE"));
  assert.ok(menu.targets.some((target) => target.id === "skip"));
});

test("the counted tally decides execution, a tie means no execution, and a GM execute choice is ignored", () => {
  let state = toDawn(FIVE);
  for (const name of ["Ann", "Ben", "Cara", "Dee", "Eli"]) {
    state = reduce(state, { type: "submit", playerId: idOf(state, name), kind: "nomination", targetId: idOf(state, "Dee") });
  }
  state = reduce(state, { type: "close-nominations" });
  for (const name of ["Ann", "Ben", "Cara"]) {
    state = reduce(state, { type: "vote", playerId: idOf(state, name), choice: idOf(state, "Dee") });
  }
  state = reduce(state, { type: "vote", playerId: idOf(state, "Dee"), choice: "skip" });
  state = reduce(state, { type: "vote", playerId: idOf(state, "Eli"), choice: "skip" });
  const executed = reduce(state, { type: "resolve", execute: "NO_EXEC" });
  assert.equal(executed.players.find((player) => player.name === "Dee").alive, false);

  let tied = toDawn(FIVE);
  for (const name of ["Ann", "Ben", "Cara", "Dee", "Eli"]) {
    tied = reduce(tied, { type: "submit", playerId: idOf(tied, name), kind: "nomination", targetId: idOf(tied, name === "Ann" ? "Ben" : "Ann") });
  }
  tied = reduce(tied, { type: "close-nominations" });
  tied = reduce(tied, { type: "vote", playerId: idOf(tied, "Ann"), choice: "skip" });
  tied = reduce(tied, { type: "vote", playerId: idOf(tied, "Ben"), choice: idOf(tied, "Ann") });
  tied = reduce(tied, { type: "vote", playerId: idOf(tied, "Cara"), choice: idOf(tied, "Ben") });
  tied = reduce(tied, { type: "vote", playerId: idOf(tied, "Dee"), choice: "skip" });
  tied = reduce(tied, { type: "vote", playerId: idOf(tied, "Eli"), choice: "skip" });
  const closed = reduce(tied, { type: "resolve", execute: idOf(tied, "Ann") });
  assert.equal(closed.players.find((player) => player.name === "Ann").alive, true);
  assert.equal(closed.players.find((player) => player.name === "Ben").alive, true);
});

test("the phone and GM enforce the dead-vote rules over HTTP", async () => {
  const { port, close } = await start(0);
  try {
    const created = await call(port, "/api/games", { body: { gmName: "Caden" } });
    const players = [];
    for (const name of ["Ann", "Ben", "Cara", "Dee", "Eli"]) {
      const joined = await call(port, `/api/games/${created.data.code}/join`, { body: { name } });
      players.push({ name, ...joined.data });
    }
    const gm = (body) => call(port, "/api/action", { token: created.data.gmToken, body });
    assert.equal((await gm({ type: "deal" })).status, 200);
    const setup = (await call(port, "/api/state", { token: created.data.gmToken })).data;
    const ann = setup.players.find((player) => player.name === "Ann");
    assert.equal((await gm({ type: "gm-kill", playerId: ann.id })).status, 200);
    assert.equal((await gm({ type: "resolve" })).data.state.phase, "ashFall");
    assert.equal((await gm({ type: "resolve" })).data.state.phase, "lumination");
    const dawn = await gm({ type: "resolve" });
    assert.equal(dawn.data.state.phase, "dawnAccord");
    const blockedEarly = await gm({ type: "resolve", execute: "NO_EXEC" });
    assert.equal(blockedEarly.status, 400);
    assert.match(blockedEarly.data.error, /Close nominations/);

    const token = players.find((player) => player.name === "Ann").token;
    const nominated = await call(port, "/api/action", { token, body: { type: "submit", kind: "nomination", targetId: dawn.data.state.players.find((p) => p.name === "Ben").id } });
    assert.equal(nominated.status, 400);
    for (const player of players.filter((seat) => seat.name !== "Ann")) {
      const other = dawn.data.state.players.find((person) => person.name === "Ben");
      await call(port, "/api/action", { token: player.token, body: { type: "submit", kind: "nomination", targetId: other.id } });
    }
    assert.equal((await gm({ type: "close-nominations" })).status, 200);
    const waiting = (await call(port, "/api/state", { token: created.data.gmToken })).data;
    assert.deepEqual(waiting.pendingDeadVotes, ["Ann"]);
    const blocked = await gm({ type: "resolve", execute: "NO_EXEC" });
    assert.equal(blocked.status, 400);
    assert.match(blocked.data.error, /Waiting on votes:.*Ann/);
    const view = (await call(port, "/api/state", { token })).data;
    assert.equal(view.menu.some((item) => item.id === "nomination"), false);
    const vote = view.menu.find((item) => item.id === "vote");
    assert.equal(vote.kind, "vote");
    assert.ok(vote.targets.some((target) => target.id === "SAVE"));
    assert.ok(vote.targets.some((target) => target.id === "skip"));
    const saved = await call(port, "/api/action", { token, body: { type: "vote", choice: "SAVE" } });
    assert.equal(saved.status, 200, saved.data.error || "");
    const gmAfter = (await call(port, "/api/state", { token: created.data.gmToken })).data;
    assert.deepEqual(gmAfter.pendingDeadVotes, []);
    assert.equal(gmAfter.voteProgress.voted, 0);
    assert.equal(gmAfter.voteProgress.eligible, 4);
    const stillWaiting = await gm({ type: "resolve", execute: "NO_EXEC" });
    assert.equal(stillWaiting.status, 400);
    for (const player of players.filter((seat) => seat.name !== "Ann")) {
      assert.equal((await call(port, "/api/action", { token: player.token, body: { type: "vote", choice: "skip" } })).status, 200);
    }
    const resolved = await gm({ type: "resolve", execute: "NO_EXEC" });
    assert.equal(resolved.status, 200, resolved.data.error || "");
  } finally {
    await close();
  }
});

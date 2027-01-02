import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { start } from "../server/index.js";
import { freshTable, reduce } from "../server/table.mjs";
import { applyForcedDeal, blankState, executeNominee, startRound } from "../sim/dist/engine.js";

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

async function openTable(port, names = ["Ava", "Ben", "Cara", "Dee", "Eli"]) {
  const created = await call(port, "/api/games", { body: { gmName: "Caden" } });
  assert.equal(created.status, 200, created.data.error || "");
  const players = [];
  for (const name of names) {
    const joined = await call(port, `/api/games/${created.data.code}/join`, { body: { name } });
    assert.equal(joined.status, 200, joined.data.error || "");
    players.push({ name, ...joined.data });
  }
  const gm = (body) => call(port, "/api/action", { token: created.data.gmToken, body });
  assert.equal((await gm({ type: "deal" })).status, 200);
  return { code: created.data.code, gmToken: created.data.gmToken, gm, players };
}

async function assignRoles(gm, wanted) {
  for (let i = 0; i < 12; i += 1) {
    const view = (await gm({ type: "settings", automate: false })).data.state;
    const mismatch = view.players.find((person) => wanted[person.name] && person.roleId !== wanted[person.name]);
    if (!mismatch) return view;
    const changed = await gm({ type: "change-role", playerId: mismatch.id, roleId: wanted[mismatch.name] });
    assert.equal(changed.status, 200, changed.data.error || "");
  }
  throw new Error("Could not assign the requested roles.");
}

function tokenOf(players, name) {
  return players.find((player) => player.name === name).token;
}

function idOf(state, name) {
  return state.players.find((player) => player.name === name).id;
}

test("finding 1: a second client cannot reclaim an occupied seat by name", async () => {
  const { port, close } = await start(0);
  try {
    const table = await openTable(port);
    const ava = table.players[0];
    const stolen = await call(port, `/api/games/${table.code}/join`, { body: { name: "ava" } });
    assert.equal(stolen.status, 400);
    assert.equal(stolen.data.error, "That room could not be joined.");
    assert.equal(stolen.data.token, undefined);
    const original = await call(port, "/api/state", { token: ava.token });
    assert.equal(original.status, 200);
    assert.equal(original.data.you.roleId, (await call(port, "/api/state", { token: table.gmToken })).data.players.find((p) => p.name === "Ava").roleId);
  } finally {
    await close();
  }
});

test("findings 2-4, 7, and 12: forged abilities are rejected and do not resolve", async () => {
  const { port, close } = await start(0);
  try {
    const table = await openTable(port);
    const wanted = {
      Ava: "voice-of-the-accord",
      Ben: "the-ashen-tyrant",
      Cara: "the-red-scar",
      Dee: "sunmark-shooter",
      Eli: "the-self-known",
    };
    const setup = await assignRoles(table.gm, wanted);
    const ids = Object.fromEntries(setup.players.map((player) => [player.name, player.id]));
    assert.equal((await table.gm({ type: "start" })).status, 200);

    const lastShot = await call(port, "/api/action", {
      token: tokenOf(table.players, "Ava"),
      body: { type: "submit", ability: "lastShot", targetId: ids.Ben },
    });
    assert.equal(lastShot.status, 400);
    const afterShot = (await call(port, "/api/state", { token: table.gmToken })).data;
    assert.equal(afterShot.players.find((player) => player.name === "Ben").alive, true);
    assert.equal((afterShot.publicLog || []).some((row) => /Sunmark shot/.test(row.text)), false);

    const nightKill = await call(port, "/api/action", {
      token: tokenOf(table.players, "Ava"),
      body: { type: "submit", ability: "kill", targetId: ids.Cara },
    });
    assert.equal(nightKill.status, 400);
    const nightView = (await call(port, "/api/state", { token: table.gmToken })).data;
    assert.equal((nightView.nightActions || []).some((row) => row.playerName === "Ava"), false);

    const nightQuestion = await call(port, "/api/action", {
      token: tokenOf(table.players, "Ava"),
      body: { type: "submit", ability: "question", targetId: ids.Ben, roleId: "the-ashen-tyrant" },
    });
    assert.equal(nightQuestion.status, 400);

    assert.equal((await table.gm({ type: "resolve" })).data.state.phase, "lumination");

    const dayKill = await call(port, "/api/action", {
      token: tokenOf(table.players, "Ava"),
      body: { type: "submit", ability: "dayKill", targetId: ids.Eli },
    });
    assert.equal(dayKill.status, 400);
    const forgedShot = await call(port, "/api/action", {
      token: tokenOf(table.players, "Ava"),
      body: { type: "submit", ability: "shot", targetId: ids.Ben },
    });
    assert.equal(forgedShot.status, 400);
    const forgedQuestion = await call(port, "/api/action", {
      token: tokenOf(table.players, "Ava"),
      body: { type: "submit", ability: "question", targetId: ids.Ben, roleId: "the-ashen-tyrant" },
    });
    assert.equal(forgedQuestion.status, 400);
    const forgedInvite = await call(port, "/api/action", {
      token: tokenOf(table.players, "Ben"),
      body: { type: "submit", ability: "invites", ids: [ids.Ava] },
    });
    assert.equal(forgedInvite.status, 400);
    const avaInbox = (await call(port, "/api/state", { token: tokenOf(table.players, "Ava") })).data;
    assert.equal((avaInbox.you.inbox || []).some((row) => /Syndic has invited you/.test(row.text)), false);
    assert.equal((avaInbox.menu || []).some((item) => item.kind === "invite"), false);

    const honestKill = await call(port, "/api/action", {
      token: tokenOf(table.players, "Cara"),
      body: { type: "submit", ability: "dayKill", targetId: ids.Ava },
    });
    assert.equal(honestKill.status, 200, honestKill.data.error || "");
    const honestQuestion = await call(port, "/api/action", {
      token: tokenOf(table.players, "Eli"),
      body: { type: "submit", ability: "question", targetId: ids.Ben, roleId: "the-ashen-tyrant" },
    });
    assert.equal(honestQuestion.status, 200, honestQuestion.data.error || "");

    const resolved = await table.gm({ type: "resolve" });
    assert.equal(resolved.status, 200, resolved.data.error || "");
    const day = resolved.data.state;
    assert.equal(day.players.find((player) => player.name === "Ava").alive, false);
    assert.equal(day.players.find((player) => player.name === "Eli").alive, true);
    assert.equal(day.players.find((player) => player.name === "Ben").alive, true);
    const eli = (await call(port, "/api/state", { token: tokenOf(table.players, "Eli") })).data;
    assert.equal((eli.you.inbox || []).some((row) => /Is Ben The Ashen Tyrant\? — Yes/.test(row.text)), true);
    const avaAfter = (await call(port, "/api/state", { token: tokenOf(table.players, "Ava") })).data;
    assert.equal((avaAfter.you.inbox || []).some((row) => / — Yes\.| — No\./.test(row.text)), false);
  } finally {
    await close();
  }
});

test("finding 5: invite-response needs a real pending Syndic invite this round", async () => {
  const { port, close } = await start(0);
  try {
    const table = await openTable(port);
    await assignRoles(table.gm, {
      Ava: "voice-of-the-accord",
      Ben: "the-ashen-tyrant",
      Cara: "the-syndic",
      Dee: "the-lumen-guard",
      Eli: "the-foresight-elder",
    });
    assert.equal((await table.gm({ type: "start" })).status, 200);
    assert.equal((await table.gm({ type: "resolve" })).data.state.phase, "lumination");
    const forged = await call(port, "/api/action", {
      token: tokenOf(table.players, "Ava"),
      body: { type: "invite-response", accept: true },
    });
    assert.equal(forged.status, 400);
    const gm = (await call(port, "/api/state", { token: table.gmToken })).data;
    assert.equal(gm.players.find((player) => player.name === "Ava").syndicate, false);

    const invited = await call(port, "/api/action", {
      token: tokenOf(table.players, "Cara"),
      body: { type: "submit", ability: "invites", ids: [gm.players.find((player) => player.name === "Ava").id] },
    });
    assert.equal(invited.status, 200, invited.data.error || "");
    assert.equal((await table.gm({ type: "resolve" })).data.state.phase, "dawnAccord");
    const accepted = await call(port, "/api/action", {
      token: tokenOf(table.players, "Ava"),
      body: { type: "invite-response", accept: true },
    });
    assert.equal(accepted.status, 200, accepted.data.error || "");
    const after = (await call(port, "/api/state", { token: table.gmToken })).data;
    assert.equal(after.players.find((player) => player.name === "Ava").syndicate, true);
  } finally {
    await close();
  }
});

test("finding 6: player dawn cards hide role and team, and living players cannot be named", async () => {
  const { port, close } = await start(0);
  try {
    const table = await openTable(port);
    const gmState = (await call(port, "/api/state", { token: table.gmToken })).data;
    const ava = gmState.players.find((player) => player.name === "Ava");
    const living = await table.gm({ type: "story-push", beatId: "night-1", playerId: ava.id });
    assert.equal(living.status, 400);
    assert.equal((await table.gm({ type: "gm-kill", playerId: ava.id })).status, 200);
    const pushed = await table.gm({ type: "story-push", beatId: "night-1", playerId: ava.id });
    assert.equal(pushed.status, 200, pushed.data.error || "");
    const other = (await call(port, "/api/state", { token: tokenOf(table.players, "Ben") })).data;
    assert.equal(other.storyLock.fallen.name, "Ava");
    assert.equal(other.storyLock.fallen.roleId, undefined);
    assert.equal(other.storyLock.fallen.roleName, undefined);
    assert.equal(other.storyLock.fallen.team, undefined);
    assert.equal(JSON.stringify(other.storyLock).includes(ava.roleId), false);
    await table.gm({ type: "story-release" });
  } finally {
    await close();
  }
});

test("finding 8: room codes are longer and join errors stay uniform", async () => {
  const { port, close } = await start(0);
  try {
    const table = await openTable(port);
    assert.match(table.code, /^[A-Z0-9]{8}$/);
    const missing = await call(port, "/api/games/ZZZZZZZZ/join", { body: { name: "Nova" } });
    const dealt = await call(port, `/api/games/${table.code}/join`, { body: { name: "Nova" } });
    const lower = await call(port, `/api/games/${table.code.toLowerCase()}/join`, { body: { name: "Ava" } });
    assert.equal(missing.status, 400);
    assert.equal(dealt.status, 400);
    assert.equal(missing.data.error, dealt.data.error);
    assert.equal(missing.data.error, "That room could not be joined.");
    assert.equal(lower.status, 400);
    assert.equal(lower.data.error, "That room could not be joined.");
  } finally {
    await close();
  }
});

test("finding 9: create, join, and chat are rate limited", async () => {
  const { port, close } = await start(0);
  try {
    let lastCreate = null;
    for (let i = 0; i < 31; i += 1) lastCreate = await call(port, "/api/games", { body: { gmName: "Caden" } });
    assert.equal(lastCreate.status, 400);
    assert.match(lastCreate.data.error, /Too many tables/);

    const created = await call(port, "/api/games", { body: { gmName: "Caden" } });
    assert.equal(created.status, 400);

    const fresh = await start(0);
    try {
      const game = await call(fresh.port, "/api/games", { body: { gmName: "Caden" } });
      const joined = await call(fresh.port, `/api/games/${game.data.code}/join`, { body: { name: "Ava" } });
      assert.equal(joined.status, 200);
      let lastChat = null;
      for (let i = 0; i < 31; i += 1) {
        lastChat = await call(fresh.port, "/api/action", {
          token: joined.data.token,
          body: { type: "chat", channel: "gm", text: "ping " + i },
        });
      }
      assert.equal(lastChat.status, 400);
      assert.match(lastChat.data.error, /Too many messages/);
    } finally {
      await fresh.close();
    }
  } finally {
    await close();
  }
});

test("finding 15: ws is on a patched release", () => {
  const installed = JSON.parse(readFileSync(new URL("../node_modules/ws/package.json", import.meta.url), "utf8"));
  const [major, minor, patch] = installed.version.split(".").map(Number);
  assert.equal(major, 8);
  assert.ok(minor > 23 || (minor === 23 && patch >= 4), installed.version);
});

test("resolution ignores a planted day kill or shot from the wrong role", () => {
  let state = applyForcedDeal({ ...blankState(), designDefaults: { D47: false }, holdWin: true }, [
    { name: "Ava", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-ashen-tyrant" },
    { name: "Cara", roleId: "the-red-scar" },
    { name: "Dee", roleId: "sunmark-shooter" },
    { name: "Eli", roleId: "the-self-known" },
  ]);
  state = startRound(state, true);
  state = reduce(state, { type: "resolve" });
  const ava = state.players.find((player) => player.name === "Ava");
  const eli = state.players.find((player) => player.name === "Eli");
  state = {
    ...state,
    actions: state.actions.concat([
      { id: "forged-kill", round: state.round, phase: "lumination", playerId: ava.id, roleId: ava.roleId, label: "Red Scar day kill", targets: [eli.id], skip: false, extra: "" },
      { id: "forged-shot", round: state.round, phase: "lumination", playerId: ava.id, roleId: ava.roleId, label: "Sunmark shot", targets: [state.players.find((p) => p.name === "Ben").id], skip: false, extra: "" },
      { id: "forged-q", round: state.round, phase: "lumination", playerId: ava.id, roleId: ava.roleId, label: "Self Known question", targets: [state.players.find((p) => p.name === "Ben").id], skip: false, extra: "Is Ben The Ashen Tyrant?" },
    ]),
  };
  state = reduce(state, { type: "resolve" });
  assert.equal(state.players.find((player) => player.name === "Eli").alive, true);
  assert.equal(state.players.find((player) => player.name === "Ben").alive, true);
  assert.equal(state.results.some((row) => row.playerId === ava.id && / — Yes\.| — No\./.test(row.text)), false);
  assert.equal((state.publicNotices || []).some((text) => /Sunmark shot/.test(text)), false);
});

test("Echo copy of the Red Scar can still land a day kill", () => {
  let state = applyForcedDeal({ ...blankState(), designDefaults: { D47: false }, holdWin: true }, [
    { name: "Echo", roleId: "the-echo-thief" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Red", roleId: "the-red-scar" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
  ]);
  state = startRound({ ...state, holdWin: true }, true);
  state = reduce(state, { type: "resolve" });
  state = {
    ...state,
    echoCopyRoleId: "the-red-scar",
    players: state.players.map((player) => (player.name === "Echo" ? { ...player, charges: 1 } : player)),
  };
  state = reduce(state, { type: "submit", playerId: state.players.find((p) => p.name === "Echo").id, ability: "dayKill", targetId: state.players.find((p) => p.name === "Ann").id });
  state = reduce(state, { type: "resolve" });
  assert.equal(state.players.find((player) => player.name === "Ann").alive, false);
});

test("the executed Sunmark Shooter can fire a last shot, and nobody else can", () => {
  let state = applyForcedDeal({ ...blankState(), holdWin: true }, [
    { name: "Shot", roleId: "sunmark-shooter" },
    { name: "Tor", roleId: "the-ashen-tyrant" },
    { name: "Ann", roleId: "voice-of-the-accord" },
    { name: "Ben", roleId: "the-lumen-guard" },
    { name: "Cara", roleId: "the-foresight-elder" },
  ]);
  state = startRound({ ...state, holdWin: true }, true);
  state = reduce(state, { type: "resolve" });
  state = reduce(state, { type: "resolve" });
  assert.equal(state.phase, "dawnAccord");
  const shot = state.players.find((player) => player.name === "Shot");
  state = executeNominee({ ...state, votes: { [state.players.find((p) => p.name === "Ann").id]: shot.id } }, shot.id);
  assert.equal(state.players.find((player) => player.name === "Shot").alive, false);
  assert.throws(
    () => reduce(state, { type: "submit", playerId: state.players.find((p) => p.name === "Ann").id, ability: "lastShot", targetId: state.players.find((p) => p.name === "Tor").id }),
    /not available/,
  );
  state = reduce(state, { type: "submit", playerId: shot.id, ability: "lastShot", targetId: state.players.find((p) => p.name === "Tor").id });
  assert.equal(state.players.find((player) => player.name === "Tor").alive, false);
});

test("fresh tables still start undealt", () => {
  assert.equal(freshTable().dealt, false);
});

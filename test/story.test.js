import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import WebSocket from "ws";
import { start } from "../server/index.js";
import { fillText, loadArcs, sortArcs } from "../server/story.mjs";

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

function nightBody() {
  const arc = JSON.parse(fs.readFileSync("story/portal-arc.json", "utf8"));
  return arc.beats.find((beat) => beat.id === "night-1").body;
}

test("story arcs load from the story folder and placeholders fill without dropping the gap", () => {
  const loaded = loadArcs();
  assert.equal(loaded.errors.length, 0);
  assert.equal(loaded.arcs[0].id, "portal-arc");
  assert.equal(loaded.arcs[0].title, "Portal Arc");
  assert.equal(loaded.arcs[0].beats.length, 14);
  const sorted = sortArcs([
    { id: "later", title: "Later Arc", order: 2 },
    { id: "portal-arc", title: "Portal Arc", order: 1 },
  ]);
  assert.equal(sorted[0].id, "portal-arc");
  const body = nightBody();
  assert.match(body, /lay in bed, the air thick with the scent of rain/);
  const she = fillText(body, { name: "Mira", pronoun: "she" });
  assert.match(she, /Mira lay in bed, the air/);
  assert.match(she, /She stirred, reaching for her lantern/);
  assert.match(she, /Her breath caught/);
  assert.match(she, /a cold, silver mark on her wrist/);
  assert.doesNotMatch(she, /\{name\}|\{[Tt]hey\}|\{[Tt]heir\}/);
  const he = fillText("{They} lost {their} lantern. {Their} name was {name}.", { name: "Theo", pronoun: "he" });
  assert.equal(he, "He lost his lantern. His name was Theo.");
  const they = fillText("{They} lost {their} lantern.", { name: "Wren", pronoun: "they" });
  assert.equal(they, "They lost their lantern.");
});

test("the GM can preview, push, and release a story beat, and players stay locked until release", async () => {
  const { port, close } = await start(0);
  try {
    const created = await call(port, "/api/games", { body: { gmName: "Caden" } });
    assert.equal(created.status, 200);
    const players = [];
    for (const name of ["Ava", "Ben", "Cara", "Dee", "Eli"]) {
      const joined = await call(port, `/api/games/${created.data.code}/join`, { body: { name } });
      assert.equal(joined.status, 200, joined.data.error || "");
      players.push({ name, ...joined.data });
    }
    const gm = (body) => call(port, "/api/action", { token: created.data.gmToken, body });
    assert.equal((await gm({ type: "deal" })).status, 200);
    const ava = players[0];
    const hidden = await call(port, "/api/state", { token: ava.token });
    assert.equal(hidden.data.story, undefined);
    assert.equal(hidden.data.storyLock, null);
    assert.equal(JSON.stringify(hidden.data).includes("Whispering Harbinger"), false);
    assert.equal(JSON.stringify(hidden.data).includes("MISSING WORDS"), false);
    const sneak = await call(port, "/api/action", { token: ava.token, body: { type: "story-push", beatId: "prologue" } });
    assert.equal(sneak.status, 400);
    const gmState = await call(port, "/api/state", { token: created.data.gmToken });
    const avaRow = gmState.data.story.cast.find((person) => person.name === "Ava");
    assert.equal(avaRow.pronoun, "they");
    assert.ok(gmState.data.story.beats.some((beat) => beat.id === "night-1"));
    const livingDawn = await gm({ type: "story-preview", beatId: "night-1", playerId: avaRow.id });
    assert.equal(livingDawn.status, 400);
    assert.match(livingDawn.data.error, /fallen player/);
    assert.equal((await gm({ type: "gm-kill", playerId: avaRow.id })).status, 200);
    const preview = await gm({ type: "story-preview", beatId: "night-1", playerId: avaRow.id });
    assert.equal(preview.status, 200, preview.data.error || "");
    const stillHidden = await call(port, "/api/state", { token: ava.token });
    assert.equal(stillHidden.data.storyLock, null);
    assert.equal(JSON.stringify(stillHidden.data).includes("MISSING WORDS"), false);
    assert.match(preview.data.state.story.preview.paragraphs.join("\n"), /lay in bed, the air thick with the scent of rain/);
    const pronoun = await gm({ type: "story-pronoun", playerId: avaRow.id, pronoun: "she" });
    assert.equal(pronoun.status, 200, pronoun.data.error || "");
    const pushed = await gm({ type: "story-push", beatId: "night-1", playerId: avaRow.id });
    assert.equal(pushed.status, 200, pushed.data.error || "");
    const locked = await call(port, "/api/state", { token: ava.token });
    assert.equal(locked.data.story, undefined);
    assert.equal(locked.data.storyLock.beatId, "night-1");
    assert.equal(locked.data.storyLock.kind, "dawn");
    assert.equal(locked.data.storyLock.fallen.name, "Ava");
    assert.equal(locked.data.storyLock.fallen.roleId, undefined);
    assert.equal(locked.data.storyLock.fallen.roleName, undefined);
    assert.equal(locked.data.storyLock.fallen.team, undefined);
    assert.equal(locked.data.storyLock.fallen.remnant, undefined);
    const text = locked.data.storyLock.paragraphs.join("\n");
    assert.match(text, /She stirred, reaching for her lantern/);
    assert.match(text, /Her breath caught/);
    assert.match(text, /lay in bed, the air thick with the scent of rain/);
    assert.equal(text.includes("quiet hope"), false);
    const socket = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token: ava.token })));
      ws.on("message", (buf) => {
        ws.close();
        resolve(JSON.parse(buf.toString()));
      });
      ws.on("error", reject);
    });
    assert.equal(socket.state.storyLock.beatId, "night-1");
    assert.equal(socket.state.story, undefined);
    const blocked = await call(port, "/api/action", { token: ava.token, body: { type: "chat", channel: "gm", text: "Can I talk?" } });
    assert.equal(blocked.status, 400);
    assert.match(blocked.data.error, /story beat/);
    const released = await gm({ type: "story-release" });
    assert.equal(released.status, 200, released.data.error || "");
    const free = await call(port, "/api/state", { token: ava.token });
    assert.equal(free.data.storyLock, null);
    const chat = await call(port, "/api/action", { token: ava.token, body: { type: "chat", channel: "gm", text: "The table is open." } });
    assert.equal(chat.status, 200, chat.data.error || "");
    const dawn = await gm({ type: "story-push", beatId: "night-2" });
    assert.equal(dawn.status, 200, dawn.data.error || "");
    assert.equal(dawn.data.state.story.preview.fallen.name, "Ava");
    const seen = await call(port, "/api/state", { token: ava.token });
    assert.match(seen.data.storyLock.paragraphs.join("\n"), /swallowed Ava/);
    await gm({ type: "story-release" });
  } finally {
    await close();
  }
});

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { start } from "../server/index.js";
import { ROLES } from "../sim/dist/engine.js";

test("the how-to-play copy is sourced, and the briefing needs no table", async () => {
  const file = JSON.parse(fs.readFileSync("briefing/how-to-play.json", "utf8"));
  const quotes = file.steps.flatMap((step) => step.blocks.filter((block) => block.kind === "quote"));
  assert.ok(quotes.length >= 8);
  for (const quote of quotes) {
    const source = fs.readFileSync(quote.source, "utf8");
    assert.equal(source.includes(quote.text), true, quote.text);
  }
  const todos = file.steps.flatMap((step) => step.blocks.filter((block) => block.kind === "todo"));
  assert.ok(todos.every((block) => block.text.startsWith("TODO:")));
  const { port, close } = await start(0);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/briefing`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.steps.length, 9);
    assert.equal(body.roles.length, 26);
    assert.equal(body.roles.length, ROLES.length);
    assert.equal(body.steps[0].title, "The story setup");
    assert.equal(body.steps.some((step) => step.id === "ash-fall"), true);
    assert.match(JSON.stringify(body.steps), /The main goal is always to kill the Ashen Tyrant/);
    assert.match(JSON.stringify(body.steps), /Never show your phone to other players/);
    assert.equal(body.todos.length, todos.length + 1);
    assert.match(body.rolesNote, /^TODO:/);
    assert.ok(body.todos.every((item) => item.text.startsWith("TODO:")));
    const tyrant = body.roles.find((role) => role.id === "the-ashen-tyrant");
    assert.equal(tyrant.team, "Ashen");
    assert.equal(tyrant.portrait, "/portraits/the-ashen-tyrant.webp");
    assert.equal(tyrant.ability, ROLES.find((role) => role.id === "the-ashen-tyrant").ability);
    const ash = body.steps.find((step) => step.id === "ash-fall").blocks.find((block) => block.type === "list");
    assert.ok(ash.items.some((item) => item.name === "The Ashen Tyrant"));
    assert.equal(ash.items.some((item) => item.name === "Voice of the Accord"), false);
  } finally {
    await close();
  }
});

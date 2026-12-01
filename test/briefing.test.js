import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { start } from "../server/index.js";
import { ROLES } from "../sim/dist/engine.js";

test("the how-to-play copy teaches players from the rulebook, and needs no table", async () => {
  const file = JSON.parse(fs.readFileSync("briefing/how-to-play.json", "utf8"));
  assert.equal(file.steps.length, 9);
  const ash = file.steps.find((step) => step.id === "ash-fall");
  assert.match(ash.points.join(" "), /Many roles act at Ash Fall/);
  assert.match(ash.points.join(" "), /Roles section/);
  assert.equal(ash.points.some((point) => /The Last Witness/.test(point)), false);
  assert.equal(JSON.stringify(ash).includes("Players who have no action may be omitted"), false);
  assert.equal(JSON.stringify(file.steps).includes("Begin Ash Fall (first night if still in setup)"), false);
  assert.equal(Object.keys(file.roles).length, 26);
  const { port, close } = await start(0);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/briefing`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.steps.length, 9);
    assert.equal(body.roles.length, ROLES.length);
    assert.equal(body.steps[0].title, "The story setup");
    assert.match(JSON.stringify(body.steps), /The main goal is to kill the Ashen Tyrant/);
    assert.match(JSON.stringify(body.steps), /Never show your phone to other players/);
    assert.match(JSON.stringify(body.steps), /three players with the most nominations/);
    assert.equal(body.todos.length, 0);
    const tyrant = body.roles.find((role) => role.id === "the-ashen-tyrant");
    assert.equal(tyrant.portrait, "/portraits/the-ashen-tyrant.webp");
    assert.match(tyrant.when, /Ash Fall/);
    assert.match(tyrant.text, /kill/);
    assert.match(tyrant.limits, /Cannot target yourself|cannot target yourself/i);
    const night = body.steps.find((step) => step.id === "ash-fall");
    assert.equal(night.points.some((point) => point.includes("The Last Witness")), false);
    assert.ok(night.portraits.some((portrait) => portrait.id === "the-ashen-tyrant"));
  } finally {
    await close();
  }
});

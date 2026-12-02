import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { start } from "../server/index.js";
import { ROLES } from "../sim/dist/engine.js";

test("the how-to-play copy teaches players from the rulebook, and needs no table", async () => {
  const file = JSON.parse(fs.readFileSync("briefing/how-to-play.json", "utf8"));
  assert.equal(file.steps.length, 8);
  assert.equal(file.steps.some((step) => step.id === "setup"), false);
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
    assert.equal(body.steps.length, 8);
    assert.equal(body.roles.length, ROLES.length);
    assert.equal(body.steps[0].title, "Goal and how you win");
    assert.equal(body.steps.some((step) => step.id === "setup"), false);
    assert.match(JSON.stringify(body.steps), /The main goal is to kill the Ashen Tyrant/);
    assert.match(JSON.stringify(body.steps), /Never show your phone to other players/);
    assert.match(JSON.stringify(body.steps), /three players with the most nominations/);
    const lumination = body.steps.find((step) => step.id === "lumination");
    assert.deepEqual(lumination.points, [
      "Lumination is just the time players talk to one another in person.",
      "People may get up and talk to others privately or in groups.",
      "Some roles may secretly use a day ability in the app. It is revealed when the GM resolves the day. The Red Scar's secret kill happens first, before a Sunmark shot and the other day actions.",
    ]);
    assert.match(body.steps.find((step) => step.id === "dawn").points[0], /Nominations happen only in the Dawn Accord/);
    assert.equal(JSON.stringify(body.steps).includes("public statement"), false);
    assert.equal(body.todos.length, 0);
    assert.deepEqual(body.phases.map((step) => step.id), ["round", "ash-fall", "lumination", "dawn"]);
    assert.deepEqual(body.phases[2].points, lumination.points);
    assert.equal(JSON.stringify(body.phases[2]).includes("statement"), false);
    assert.equal(JSON.stringify(body.phases[2]).includes("nominat"), false);
    const glossary = body.glossary.flatMap((group) => group.entries);
    const joined = JSON.stringify(body.glossary);
    assert.equal(joined.includes("team chat"), false);
    assert.equal(joined.includes("half the time"), false);
    assert.equal(joined.includes("public statement"), false);
    assert.equal(joined.includes("for balance"), false);
    for (const group of body.glossary) {
      const names = group.entries.map((entry) => entry.name);
      assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
    }
    const ashTouched = glossary.find((entry) => entry.id === "ash-touched");
    const ashWords = `${ashTouched.text} ${ashTouched.more}`;
    assert.match(ashWords, /One secret player, chosen at the start, keeps it all game and doesn't know it/);
    assert.match(ashWords, /Any information they receive may be true or false/);
    assert.match(ashWords, /It is not a team/);
    assert.match(ashWords, /doesn't stop non-information abilities/);
    const mire = glossary.find((entry) => entry.id === "mire-touched");
    const mireWords = `${mire.text} ${mire.more}`;
    assert.match(mireWords, /poisoned player gets false information/);
    assert.match(mireWords, /doesn't disable non-information abilities/);
    assert.match(mireWords, /until the end of the next Dawn Accord/);
    assert.match(mireWords, /Poisoned 3 times total in a game, you die at the next Ash Fall/);
    assert.match(mireWords, /shield stops the death but not the poison/);
    assert.match(mireWords, /Watching Eye can cure it/);
    const luminationWord = glossary.find((entry) => entry.id === "lumination");
    assert.match(luminationWord.text, /talk to one another in person/);
    assert.match(luminationWord.text, /privately or in groups/);
    assert.equal(luminationWord.more, "");
    assert.match(glossary.find((entry) => entry.id === "nomination").text, /only during the Dawn Accord/);
    assert.equal(JSON.stringify(file.steps).includes("team chat"), false);
    const tyrant = body.roles.find((role) => role.id === "the-ashen-tyrant");
    assert.equal(tyrant.portrait, "/portraits/the-ashen-tyrant.webp");
    assert.match(tyrant.when, /Ash Fall/);
    assert.match(tyrant.text, /kill/);
    assert.match(tyrant.limits, /Cannot target yourself|cannot target yourself/i);
    const scar = body.roles.find((role) => role.id === "the-red-scar");
    assert.match(scar.when, /including the first day/);
    assert.match(scar.limits, /can use it on the first day/);
    assert.equal(scar.limits.includes("cannot use it on the first day"), false);
    const night = body.steps.find((step) => step.id === "ash-fall");
    assert.equal(night.points.some((point) => point.includes("The Last Witness")), false);
    assert.ok(night.portraits.some((portrait) => portrait.id === "the-ashen-tyrant"));
  } finally {
    await close();
  }
});

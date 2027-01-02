import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { roleOf } from "../sim/dist/engine.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STORY_DIR = path.join(ROOT, "story");
const cache = new Map();

const PRONOUNS = {
  they: { they: "they", They: "They", their: "their", Their: "Their" },
  he: { they: "he", They: "He", their: "his", Their: "His" },
  she: { they: "she", They: "She", their: "her", Their: "Her" },
};

export function sortArcs(arcs) {
  return [...arcs].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.title).localeCompare(String(b.title)));
}

export function loadArcs() {
  let names = [];
  try {
    names = fs.readdirSync(STORY_DIR).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return { arcs: [], errors: ["The story folder is missing."] };
  }
  const arcs = [];
  const errors = [];
  for (const name of names) {
    const full = path.join(STORY_DIR, name);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    const hit = cache.get(full);
    if (hit && hit.mtime === stat.mtimeMs) {
      if (hit.error) errors.push(hit.error);
      else arcs.push(hit.arc);
      continue;
    }
    try {
      const arc = JSON.parse(fs.readFileSync(full, "utf8"));
      if (!arc.id || !arc.title || !Array.isArray(arc.beats)) {
        const error = `${name} needs an id, a title, and a beats list.`;
        cache.set(full, { mtime: stat.mtimeMs, error });
        errors.push(error);
        continue;
      }
      cache.set(full, { mtime: stat.mtimeMs, arc });
      arcs.push(arc);
    } catch {
      const error = `${name} is not valid JSON.`;
      cache.set(full, { mtime: stat.mtimeMs, error });
      errors.push(error);
    }
  }
  return { arcs: sortArcs(arcs), errors };
}

export function arcById(id) {
  return loadArcs().arcs.find((arc) => arc.id === id) || null;
}

export function fillText(body, subject = {}) {
  const words = PRONOUNS[subject.pronoun] || PRONOUNS.they;
  const name = subject.name || "";
  return String(body || "")
    .replaceAll("{They}", words.They)
    .replaceAll("{they}", words.they)
    .replaceAll("{Their}", words.Their)
    .replaceAll("{their}", words.their)
    .replaceAll("{name}", name);
}

export function recentDeathId(engine) {
  const obituary = engine?.obituary || [];
  if (obituary.length) return obituary[obituary.length - 1].id || "";
  const rounds = Object.keys(engine?.nightDeaths || {}).sort((a, b) => Number(b) - Number(a));
  for (const round of rounds) {
    const names = engine.nightDeaths[round] || [];
    const name = names[names.length - 1];
    const player = (engine.players || []).find((item) => item.name === name);
    if (player) return player.id;
  }
  return "";
}

function paradoxForm(engine, player) {
  if (!player || player.roleId !== "the-luminary-paradox") return "";
  if (engine.paradoxForm === "lumen" || engine.paradoxForm === "ashen" || engine.paradoxForm === "split") return engine.paradoxForm;
  if (engine.paradoxConverted && player.team === "Ashen") return "ashen";
  return "split";
}

function remnantFor(player, form) {
  if (!player?.roleId) return "";
  if (player.roleId === "the-luminary-paradox" && (form === "lumen" || form === "ashen")) {
    return `/portraits-remnant/the-luminary-paradox-${form}-remnant.webp`;
  }
  return `/portraits-remnant/${player.roleId}-remnant.webp`;
}

function paragraphs(body) {
  return String(body || "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function companyFor(engine, beat) {
  if (!engine?.winner || beat.kind !== "ending") return [];
  const players = engine.players || [];
  let picked = [];
  if (beat.faction === "lumen") picked = players.filter((player) => player.alive && player.team === "Lumen");
  else if (beat.faction === "ashen") picked = players.filter((player) => player.alive && player.team === "Ashen");
  else if (beat.faction === "syndic") picked = players.filter((player) => player.alive && (player.syndicateMember || player.roleId === "the-syndic"));
  return picked.map((player) => ({
    name: player.name,
    remnant: remnantFor(player, paradoxForm(engine, player)),
  }));
}

export function renderCard(game, card) {
  const arc = arcById(card.arcId);
  const beat = arc?.beats.find((item) => item.id === card.beatId);
  if (!beat) throw new Error("That beat is no longer in the story folder.");
  const player = (game.engine.players || []).find((item) => item.id === card.playerId) || null;
  const pronoun = (game.story?.pronouns || {})[player?.id] || "they";
  const subject = player ? { name: player.name, pronoun } : { name: "", pronoun: "they" };
  const form = player ? paradoxForm(game.engine, player) : "";
  const role = player?.roleId ? roleOf(player.roleId) : null;
  return {
    beatId: beat.id,
    kind: beat.kind,
    faction: beat.faction || "",
    kicker: beat.kicker || "",
    title: beat.title || "",
    subtitle: beat.subtitle || "",
    companyLabel: beat.companyLabel || "",
    phaseLine: beat.phaseLine || "",
    paragraphs: paragraphs(fillText(beat.body, subject)),
    fallen: beat.kind === "dawn" && player
      ? {
          id: player.id,
          name: player.name,
          roleId: player.roleId,
          roleName: role?.name || "",
          team: player.team || "",
          remnant: remnantFor(player, form),
        }
      : null,
    company: companyFor(game.engine, beat),
  };
}

export function ensureStory(game) {
  if (!game.story || typeof game.story !== "object") {
    game.story = { arcId: "portal-arc", pronouns: {}, active: null, preview: null };
  }
  if (!game.story.pronouns) game.story.pronouns = {};
  if (!game.story.arcId) game.story.arcId = "portal-arc";
  return game.story;
}

function beatCard(game, action) {
  const story = ensureStory(game);
  const arc = arcById(story.arcId);
  if (!arc) throw new Error("That story arc is not in the story folder.");
  const beat = arc.beats.find((item) => item.id === action.beatId);
  if (!beat) throw new Error("That beat is not in this arc.");
  let playerId = "";
  if (beat.kind === "dawn") {
    playerId = action.playerId || recentDeathId(game.engine);
    const player = (game.engine.players || []).find((item) => item.id === playerId);
    if (!player) throw new Error("Pick the fallen player.");
    if (player.alive) throw new Error("Dawn cards can only name a fallen player.");
  }
  return { arcId: arc.id, beatId: beat.id, playerId };
}

export function applyStory(game, action) {
  const story = ensureStory(game);
  if (action.type === "story-arc") {
    const arc = arcById(action.arcId);
    if (!arc) throw new Error("That story arc is not in the story folder.");
    story.arcId = arc.id;
    story.preview = null;
    return;
  }
  if (action.type === "story-pronoun") {
    if (!["he", "she", "they"].includes(action.pronoun)) throw new Error("Pronoun must be he, she, or they.");
    const player = (game.engine.players || []).find((item) => item.id === action.playerId);
    if (!player) throw new Error("Unknown player.");
    story.pronouns[player.id] = action.pronoun;
    return;
  }
  if (action.type === "story-preview" || action.type === "story-push") {
    const card = beatCard(game, action);
    if (action.type === "story-push") story.active = card;
    story.preview = card;
    return;
  }
  if (action.type === "story-release") {
    story.active = null;
    return;
  }
  throw new Error("Unknown story action.");
}

function playerStoryCard(card) {
  if (!card) return null;
  const fallen = card.fallen
    ? { id: card.fallen.id, name: card.fallen.name }
    : null;
  return { ...card, fallen };
}

export function storyView(game, viewer) {
  const story = ensureStory(game);
  if (viewer.kind !== "gm") {
    return { storyLock: story.active ? playerStoryCard(renderCard(game, story.active)) : null };
  }
  const loaded = loadArcs();
  const arc = arcById(story.arcId) || loaded.arcs[0] || null;
  if (arc && story.arcId !== arc.id) story.arcId = arc.id;
  return {
    story: {
      arcs: loaded.arcs.map((item) => ({ id: item.id, title: item.title })),
      errors: loaded.errors,
      arcId: arc?.id || "",
      beats: (arc?.beats || []).map((beat) => ({
        id: beat.id,
        kind: beat.kind,
        night: beat.night || 0,
        title: beat.title,
        faction: beat.faction || "",
      })),
      cast: (game.engine.players || []).map((player) => ({
        id: player.id,
        name: player.name,
        roleName: player.roleId ? roleOf(player.roleId).name : "",
        team: player.team || "",
        alive: player.alive !== false,
        pronoun: story.pronouns[player.id] || "they",
      })),
      recentDeathId: recentDeathId(game.engine),
      preview: story.preview ? renderCard(game, story.preview) : null,
      active: story.active ? { beatId: story.active.beatId, playerId: story.active.playerId || "" } : null,
    },
  };
}

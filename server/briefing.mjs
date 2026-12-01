import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ROLES, rulebookFor } from "../sim/dist/engine.js";

const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../briefing/how-to-play.json");
const TEAM_ORDER = ["Lumen", "Ashen", "Unaligned"];

function firstSentence(text) {
  const match = String(text || "").match(/^.*?[.!](\s|$)/);
  return match ? match[0].trim() : String(text || "");
}

function roleById(id) {
  return ROLES.find((role) => role.id === id) || null;
}

export function presentRole(role) {
  return {
    id: role.id,
    name: role.name,
    team: role.team,
    short: role.short,
    ability: role.ability,
    portrait: `/portraits/${role.id}.webp`,
  };
}

function resolveBlock(block, book) {
  if (block.kind === "quote") {
    return { type: "p", text: block.text, source: block.source };
  }
  if (block.kind === "todo") {
    return { type: "todo", text: block.text };
  }
  if (block.kind === "rulebook-headline") {
    return { type: "p", text: book.headline, source: "Player rulebook" };
  }
  if (block.kind === "rulebook-note") {
    return { type: "p", text: book.note, source: "Player rulebook" };
  }
  if (block.kind === "rulebook-goals") {
    return {
      type: "goals",
      source: "Player rulebook",
      items: (book.goals || []).filter((goal) => goal.text).map((goal) => ({ side: goal.side, text: goal.text })),
    };
  }
  if (block.kind === "role-short" || block.kind === "role-excerpt") {
    const role = roleById(block.roleId);
    if (!role) throw new Error("Unknown role in the briefing: " + block.roleId);
    const text = block.kind === "role-short" ? role.short : block.text;
    if (block.kind === "role-excerpt" && !role.ability.includes(text) && !role.short.includes(text)) {
      throw new Error("That excerpt is not in " + role.name + ".");
    }
    return { type: "p", text, source: role.name };
  }
  if (block.kind === "roles-where") {
    const items = ROLES.filter((role) => role[block.field] !== block.not).map((role) => ({
      name: role.name,
      text: firstSentence(role.ability),
    }));
    return { type: "list", label: block.label, items };
  }
  throw new Error("Unknown briefing block.");
}

export function loadBriefing() {
  const raw = JSON.parse(fs.readFileSync(FILE, "utf8"));
  const book = rulebookFor(10, null);
  const steps = (raw.steps || []).map((step) => ({
    id: step.id,
    title: step.title,
    blocks: (step.blocks || []).map((block) => resolveBlock(block, book)),
  }));
  const roles = [...ROLES].sort((a, b) => TEAM_ORDER.indexOf(a.team) - TEAM_ORDER.indexOf(b.team) || a.name.localeCompare(b.name));
  const todos = [];
  for (const step of steps) {
    for (const block of step.blocks) {
      if (block.type === "todo") todos.push({ step: step.title, text: block.text });
    }
  }
  if (typeof raw.rolesNote === "string" && raw.rolesNote) todos.push({ step: "Roles", text: raw.rolesNote });
  return {
    steps,
    roles: roles.map(presentRole),
    teams: TEAM_ORDER,
    rolesNote: raw.rolesNote || "",
    todos,
  };
}

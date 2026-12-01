import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ROLES } from "../sim/dist/engine.js";

const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../briefing/how-to-play.json");
const TEAM_ORDER = ["Lumen", "Ashen", "Unaligned"];
export const PHASE_GUIDE_IDS = ["round", "ash-fall", "lumination", "dawn"];

function roleById(id) {
  return ROLES.find((role) => role.id === id) || null;
}

export function loadBriefing() {
  const raw = JSON.parse(fs.readFileSync(FILE, "utf8"));
  const extras = raw.roles || {};
  const steps = (raw.steps || []).map((step) => ({
    id: step.id,
    title: step.title,
    points: step.points || [],
    todo: step.todo || "",
    portraits: (step.portraits || []).map((id) => {
      const role = roleById(id);
      if (!role) throw new Error("Unknown portrait role in the briefing: " + id);
      return { id: role.id, name: role.name, team: role.team, portrait: `/portraits/${role.id}.webp` };
    }),
  }));
  const roles = [...ROLES]
    .sort((a, b) => TEAM_ORDER.indexOf(a.team) - TEAM_ORDER.indexOf(b.team) || a.name.localeCompare(b.name))
    .map((role) => {
      const extra = extras[role.id] || {};
      return {
        id: role.id,
        name: role.name,
        team: role.team,
        short: role.short,
        ability: role.ability,
        text: extra.text || role.ability,
        when: extra.when || "",
        limits: extra.limits || "",
        portrait: `/portraits/${role.id}.webp`,
      };
    });
  const todos = [];
  for (const step of steps) {
    if (step.todo) todos.push({ step: step.title, text: step.todo });
  }
  if (typeof raw.rolesNote === "string" && raw.rolesNote) todos.push({ step: "Roles", text: raw.rolesNote });
  return {
    steps,
    phases: PHASE_GUIDE_IDS.map((id) => steps.find((step) => step.id === id)).filter(Boolean),
    roles,
    teams: TEAM_ORDER,
    rolesNote: raw.rolesNote || "",
    todos,
  };
}

import {
  DESIGN_DEFAULTS,
  NO_EXEC,
  ROLES,
  answerSelfKnownQuestion,
  applyDeal,
  blankState,
  castNomination,
  castPlayerVote,
  closeDawnAccord,
  computeDawnBallot,
  cutoffInfo,
  enterParadoxFlip,
  executeNominee,
  phaseLabel,
  resolveAshFall,
  resolveLumination,
  roleOf,
  setAshTouched,
  setSoulboundPair,
  startRound,
  applyDeath,
  checkWins,
  tallies,
  deadVoteInfo,
  nominationWeight,
  winnerLabel,
  addLog,
  rulebookFor,
  countTeams,
  deathsUntilRecharge,
  setupStartInfo,
  suggestSoulboundPair,
  soulboundRequired,
  hasSoulboundPair,
  MAX_PLAYERS,
  buildReminders,
} from "../sim/dist/engine.js";
import { applyScriptAction, canLastShot, legalAshMoves, legalDayMoves } from "../sim/lib/actions.mjs";

export function freshTable() {
  return {
    ...blankState(),
    setupNames: [],
    holdWin: true,
    // Live tables let the Red Scar act on the first day. Sim scripts keep the engine default (D47 on).
    designDefaults: { D47: false },
    log: [{ id: "boot", text: "Room open. Players join with the code, then the GM deals." }],
  };
}

function cleanName(name) {
  const clean = String(name || "").trim().slice(0, 24);
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .'-]{0,23}$/u.test(clean)) return "";
  return clean;
}

export function reduce(state, action) {
  switch (action.type) {
    case "add-player": {
      if (state.dealt) throw new Error("The game has already been dealt.");
      const name = cleanName(action.name);
      if (!name) throw new Error("Enter a name.");
      if (state.setupNames.some((n) => n.toLowerCase() === name.toLowerCase())) throw new Error("That name is already at the table.");
      if (state.setupNames.length >= MAX_PLAYERS) throw new Error("This table is full.");
      return { ...state, setupNames: state.setupNames.concat(name) };
    }
    case "reorder": {
      if (state.dealt) throw new Error("The seating is locked.");
      const names = state.setupNames.slice();
      let i = action.name ? names.indexOf(action.name) : -1;
      if (i < 0 && typeof action.playerId === "string" && action.playerId.startsWith("seat")) {
        const n = Number(action.playerId.slice(4));
        if (Number.isInteger(n)) i = n;
      }
      if (i < 0 && action.playerId) i = names.indexOf(action.playerId);
      const j = i + (action.dir === "up" ? -1 : 1);
      if (i < 0 || j < 0 || j >= names.length) return state;
      const swap = names[i];
      names[i] = names[j];
      names[j] = swap;
      return { ...state, setupNames: names };
    }
    case "settings": {
      if (typeof action.automate === "boolean") {
        if (Object.keys(action).every((key) => key === "type" || key === "automate")) return { ...state, automate: action.automate };
        if (!state.dealt) state = { ...state, automate: action.automate };
      }
      if (state.dealt) {
        if (typeof action.automate === "boolean") return { ...state, automate: action.automate };
        throw new Error("Setup is locked once roles are dealt.");
      }
      const next = { ...state };
      if (typeof action.cutoff === "boolean") next.testCutoff75 = action.cutoff;
      if (typeof action.testCutoff75 === "boolean") next.testCutoff75 = action.testCutoff75;
      if (typeof action.atFalsePct === "number") next.atFalsePct = Math.max(0, Math.min(100, Math.round(action.atFalsePct)));
      if (action.unalignedPick === -1 || action.unalignedPick === 0 || action.unalignedPick === 1) next.unalignedPick = action.unalignedPick;
      if (action.ashenPick === -1 || action.ashenPick === 3 || action.ashenPick === 4) next.ashenPick = action.ashenPick;
      if (action.unalignedWide === -1 || action.unalignedWide === 1 || action.unalignedWide === 2) next.unalignedWide = action.unalignedWide;
      if (action.designDefaults && typeof action.designDefaults === "object") {
        next.designDefaults = { ...(state.designDefaults || {}) };
        for (const [id, value] of Object.entries(action.designDefaults)) {
          if (typeof value === "boolean") next.designDefaults[id] = value;
        }
      }
      if (action.allDefaults === "on") next.designDefaults = {};
      if (action.allDefaults === "off") next.designDefaults = Object.fromEntries(DESIGN_DEFAULTS.map((d) => [d.id, false]));
      return next;
    }
    case "autofill":
      return state;
    case "deal": {
      if (state.dealt) throw new Error("Roles are already dealt.");
      const next = applyDeal(state, state.setupNames);
      if (!next.dealt) throw new Error("Deal needs 5 to 20 names.");
      return { ...next, automate: state.automate === true, holdWin: true, roleWarning: "" };
    }
    case "change-role":
      return changeRole(state, action);
    case "edit-night": {
      if (state.phase !== "ashFall" && state.phase !== "lumination") throw new Error("That phase is closed.");
      const phase = state.phase;
      if (!state.actions.some((item) => item.id === action.actionId && item.phase === phase && item.round === state.round)) {
        throw new Error("That action is not in this phase.");
      }
      const actions = state.actions.map((item) => {
        if (item.id !== action.actionId || item.phase !== phase || item.round !== state.round) return item;
        if (action.undo) return { ...item, skip: false, targets: item.voidedTargets || [], voidedTargets: [] };
        if (action.void) return { ...item, skip: true, targets: [], voidedTargets: (item.targets || []).slice(), extra: "" };
        const targets = [action.targetId, action.targetId2].filter(Boolean);
        if (targets.length < 1) throw new Error("Choose a target.");
        return { ...item, skip: false, targets, voidedTargets: [] };
      });
      const when = phase === "lumination" ? "day" : "night";
      return addLog({ ...state, actions }, `GM edited a ${when} action. Nothing is applied until the ${when} is resolved.`);
    }
    case "ash-touched": {
      if (!state.dealt) throw new Error("Deal first.");
      const person = state.players.find((p) => p.id === action.playerId);
      if (person?.team === "Ashen") return pushPlain(state, person.name + " was not marked Ash Touched. Ashen are immune.");
      return pushPlain(setAshTouched(state, action.playerId || ""), person ? "GM marked " + person.name + " Ash Touched." : "GM cleared Ash Touched.");
    }
    case "undo-ash": {
      if (!state.dealt) throw new Error("Deal first.");
      const person = state.players.find((p) => p.id === action.playerId);
      if (!person) throw new Error("Unknown player.");
      return pushPlain({
        ...state,
        players: state.players.map((p) => (p.id === person.id ? { ...p, ashTouched: false } : p)),
      }, "GM cleared Ash Touched on " + person.name + ".");
    }
    case "gm-mire": {
      if (!state.dealt) throw new Error("Deal first.");
      const person = state.players.find((p) => p.id === action.playerId);
      if (!person) throw new Error("Unknown player.");
      if (person.team === "Ashen") return pushPlain(state, person.name + " was not marked Mire Touched. Ashen are immune.");
      return pushPlain({
        ...state,
        players: state.players.map((p) => (p.id === person.id ? { ...p, gmMire: true } : p)),
      }, "GM marked " + person.name + " Mire Touched. Players are not told.");
    }
    case "undo-mire": {
      if (!state.dealt) throw new Error("Deal first.");
      const person = state.players.find((p) => p.id === action.playerId);
      if (!person) throw new Error("Unknown player.");
      return pushPlain({
        ...state,
        players: state.players.map((p) => (p.id === person.id ? { ...p, gmMire: false } : p)),
      }, "GM cleared the Mire Touched note on " + person.name + ".");
    }
    case "gm-kill": {
      if (!state.dealt) throw new Error("Deal first.");
      if (state.gmEnded) throw new Error("The game is over.");
      const person = state.players.find((p) => p.id === action.playerId);
      if (!person?.alive) throw new Error("That player is already dead.");
      const snapshot = {
        players: state.players.map((p) => ({ ...p })),
        deathCount: state.deathCount || 0,
        tyrantHasDied: state.tyrantHasDied,
        successorId: state.successorId,
        shadowTakeover: state.shadowTakeover,
        successionOver: state.successionOver,
        successionPasses: state.successionPasses,
        peaceRound: state.peaceRound,
        nightOfPeace: state.nightOfPeace,
        publicNotices: [...(state.publicNotices || [])],
        nightDeaths: { ...(state.nightDeaths || {}) },
        obituary: (state.obituary || []).slice(),
        suggestedWinner: state.suggestedWinner || "",
        suggestedReason: state.suggestedReason || "",
      };
      let next = applyDeath({ ...state, holdWin: true }, person.id, "the GM");
      next = checkWins(next, next.phase === "dawnAccord");
      next = recordDeaths(state.players, next, state.phase, state.round);
      const diedNow = snapshot.players.filter((before) => before.alive && !next.players.find((p) => p.id === before.id)?.alive).map((before) => before.name);
      const prior = (next.nightDeaths || {})[String(state.round)] || [];
      const list = [...prior];
      for (const name of diedNow) if (!list.includes(name)) list.push(name);
      next = {
        ...next,
        holdWin: true,
        nightDeaths: { ...(next.nightDeaths || {}), [String(state.round)]: list },
        publicNotices: tonightNotice(next.publicNotices, list),
        gmKillUndo: { ...(state.gmKillUndo || {}), [person.id]: snapshot },
      };
      return pushPlain(next, "GM killed " + person.name + ".");
    }
    case "undo-kill": {
      if (!state.dealt) throw new Error("Deal first.");
      const snap = (state.gmKillUndo || {})[action.playerId];
      if (!snap) throw new Error("There is no kill to undo.");
      const person = state.players.find((p) => p.id === action.playerId);
      const rest = { ...(state.gmKillUndo || {}) };
      delete rest[action.playerId];
      return pushPlain({
        ...state,
        ...snap,
        holdWin: true,
        gmEnded: state.gmEnded,
        automate: state.automate,
        gmKillUndo: rest,
        gmPlainLog: state.gmPlainLog,
      }, "GM undid the kill on " + (person?.name || "that player") + ". " + (person?.name || "They") + " " + (person ? "is" : "are") + " alive again.");
    }
    case "timer-start":
      return startPhaseTimer(state, action.minutes);
    case "timer-pause":
      return pausePhaseTimer(state);
    case "timer-resume":
      return resumePhaseTimer(state);
    case "timer-add":
      return addPhaseTimer(state, action.seconds);
    case "timer-stop":
      return { ...state, phaseTimer: null };
    case "end-game": {
      if (!state.dealt) throw new Error("Deal first.");
      if (!action.confirm) throw new Error("Confirm the ending.");
      const winner = action.winner;
      if (!["lumen", "ashen", "syndic", "shadow"].includes(winner)) throw new Error("Pick who won.");
      const closed = addLog({ ...state, winner, gmEnded: true, suggestedWinner: "", suggestedReason: "", phaseTimer: null }, "GM ended the game. Result: " + winnerLabel(winner) + ".");
      return stampLeaving(state, closed);
    }
    case "soulbound": {
      if (!state.dealt) throw new Error("Deal first.");
      return setSoulboundPair(state, action.a, action.b);
    }
    case "start":
      return beginGame(state);
    case "suggest-soulbound": {
      if (!state.dealt) throw new Error("Deal first.");
      return suggestSoulboundPair(state);
    }
    case "mind-override": {
      if (!state.dealt) throw new Error("Deal first.");
      const shown = action.shown && typeof action.shown === "object" ? action.shown : {};
      const forced = { ...(state.forcedMindMasks || {}) };
      const masks = { ...(state.mindMasks || {}) };
      for (const [playerId, roleId] of Object.entries(shown)) {
        if (!state.players.some((p) => p.id === playerId)) continue;
        if (!ROLES.some((r) => r.id === roleId && r.team === "Lumen")) continue;
        forced[playerId] = roleId;
        masks[playerId] = roleId;
      }
      return addLog(
        { ...state, forcedMindMasks: forced, mindMasks: masks },
        "GM updated the Ashen Mind list. The next snapshot uses it.",
      );
    }
    case "submit":
      return submit(state, action);
    case "vote": {
      if (state.phase !== "dawnAccord") throw new Error("Voting is closed.");
      if (!state.ballotLocked) throw new Error("Voting opens after nominations close.");
      const voter = state.players.find((p) => p.id === action.playerId);
      if (!voter) throw new Error("Unknown player.");
      assertLegalVote(state, voter, action.choice);
      const existing = (state.votes || {})[action.playerId];
      if (existing && existing !== action.choice) throw new Error("Vote submitted.");
      if (existing) return state;
      if (!voter.alive && summonedPersonalVoteBlocked(state, voter) && action.choice !== "SAVE" && action.choice !== "skip") {
        throw new Error("You were summoned this Accord, so your personal final vote stays unspent.");
      }
      if (!voter.alive && action.choice !== "SAVE" && action.choice !== "skip" && deadVoteBlockedNow(state, voter)) {
        throw new Error("Max votes reached. Three dead votes have already been cast this Accord. You keep your final vote.");
      }
      const next = castPlayerVote(state, action.playerId, action.choice);
      if (!voter.alive && action.choice !== "SAVE" && action.choice !== "skip" && (next.votes || {})[action.playerId] !== action.choice) {
        throw new Error("Max votes reached. Three dead votes have already been cast this Accord. You keep your final vote.");
      }
      return next;
    }
    case "invite-response":
      return answerInvite(state, action);
    case "notes": {
      const text = String(action.text || "").slice(0, 4000);
      return {
        ...state,
        players: state.players.map((p) => (p.id === action.playerId ? { ...p, notes: text } : p)),
      };
    }
    case "gm-note": {
      const text = String(action.text || "").slice(0, 4000);
      return {
        ...state,
        players: state.players.map((p) => (p.id === action.playerId ? { ...p, gmNotes: text } : p)),
      };
    }
    case "close-nominations": {
      if (state.phase !== "dawnAccord") throw new Error("Nominations are not open.");
      if (state.ballotLocked) throw new Error("Nominations are already closed.");
      const locked = computeDawnBallot(state);
      return addLog({ ...locked, ballotLocked: true }, "GM closed nominations. The ballot is locked.");
    }
    case "resolve":
      return advance(state, action);
    case "coin": {
      if (!state.pendingParadoxFlip) throw new Error("No coin is waiting.");
      if (action.result !== "heads" && action.result !== "tails") throw new Error("Call heads or tails.");
      const flipped = enterParadoxFlip(state, action.result === "heads");
      if (action.result === "heads") return { ...flipped, paradoxForm: "split" };
      return applyParadoxForm(flipped, "ashen", { silent: true });
    }
    case "paradox-form":
      return applyParadoxForm(state, action.form);
    default:
      throw new Error("Unknown action.");
  }
}

function personByTarget(state, targetId) {
  if (!targetId || targetId === "skip") return null;
  return state.players.find((p) => p.id === targetId || p.name === targetId) || null;
}

function submittedAbility(action) {
  let ability = action.ability || action.kind || "";
  if (ability === "scar") ability = "dayKill";
  if (ability === "night") ability = action.ability || "";
  if (ability === "invite") ability = "invites";
  if (ability === "recruit-shield") ability = "syndShield";
  return ability;
}

function holdsInvite(state, player) {
  return legalDayMoves(state, player).some((move) => move.action === "invite") || (
    player.alive &&
    (player.roleId === "the-syndic" || player.tempRoleId === "the-syndic" || (player.roleId === "the-echo-thief" && state.echoCopyRoleId === "the-syndic"))
  );
}

function pendingSyndicInvite(state, player) {
  if (!player?.alive || player.syndicateMember) return false;
  if (state.phase !== "lumination" && state.phase !== "dawnAccord") return false;
  if ((state.inviteAnswered || {})[player.id] === state.round) return false;
  const invited = (state.results || []).some(
    (row) => row.playerId === player.id && Number(row.round) === Number(state.round) && String(row.text || "").startsWith("The Syndic has invited you"),
  );
  if (!invited) return false;
  return (state.actions || []).some((item) => {
    if (item.round !== state.round || item.phase !== "lumination" || item.label !== "Syndic invite") return false;
    if (!(item.targets || []).includes(player.id)) return false;
    const actor = state.players.find((p) => p.id === item.playerId);
    return Boolean(actor && holdsInvite(state, actor));
  });
}

function answerInvite(state, action) {
  const player = state.players.find((p) => p.id === action.playerId);
  if (!player) throw new Error("Unknown player.");
  if (!pendingSyndicInvite(state, player)) throw new Error("There is no syndicate invite for you this round.");
  const next = applyScriptAction(state, { player: player.id, action: "answerInvite", accept: Boolean(action.accept) });
  return { ...next, inviteAnswered: { ...(state.inviteAnswered || {}), [player.id]: state.round } };
}

function votedAsLiving(state, player) {
  if (player.alive) return true;
  return (state.dawnLivingIds || []).includes(player.id);
}

function isDeadFinalVoter(state, player) {
  return Boolean(player && !player.alive && player.finalVoteAvailable && !votedAsLiving(state, player));
}

function deadVotesCast(state) {
  return deadVoteInfo(state).deadCast.length;
}

function deadVoteBlockedNow(state, player) {
  if (!isDeadFinalVoter(state, player)) return false;
  const current = (state.votes || {})[player.id];
  if (current && current !== "SAVE") return false;
  return deadVotesCast(state) >= 3;
}

function d53On(state) {
  return state.designDefaults?.D53 !== false;
}

function summonedPersonalVoteBlocked(state, player) {
  return Boolean(d53On(state) && (state.summonedIds || []).includes(player.id));
}

function pendingDeadVoters(state) {
  if (state.phase !== "dawnAccord" || !state.ballotLocked || state.lastShotWindow) return [];
  return state.players.filter((player) => (
    isDeadFinalVoter(state, player) &&
    !summonedPersonalVoteBlocked(state, player) &&
    !(state.votes || {})[player.id]
  ));
}

function pendingLivingVoters(state) {
  if (state.phase !== "dawnAccord" || !state.ballotLocked || state.lastShotWindow) return [];
  return state.players.filter((player) => player.alive && !(state.votes || {})[player.id]);
}

function pendingTallyVoters(state) {
  return pendingLivingVoters(state).concat(pendingDeadVoters(state));
}

function stampDawnLiving(state) {
  if (state.phase !== "dawnAccord") return state;
  return { ...state, dawnLivingIds: state.players.filter((player) => player.alive).map((player) => player.id) };
}

function assertLegalVote(state, player, choice) {
  const ballot = new Set((state.nominees || []).filter(Boolean));
  if (player.alive) {
    if (choice !== "skip" && !ballot.has(choice)) throw new Error("That vote is not on the ballot.");
    return;
  }
  if (!isDeadFinalVoter(state, player)) throw new Error("You cannot vote.");
  if (summonedPersonalVoteBlocked(state, player) && choice !== "SAVE" && choice !== "skip") {
    throw new Error("You were summoned this Accord, so your personal final vote stays unspent.");
  }
  if (choice !== "SAVE" && choice !== "skip" && !ballot.has(choice)) throw new Error("That vote is not on the ballot.");
}

function assertLegalSubmit(state, player, action) {
  if (action.kind === "nomination") {
    if (state.phase !== "dawnAccord") throw new Error("You cannot nominate now.");
    if (state.ballotLocked) throw new Error("Nominations are closed.");
    if (!player.alive) throw new Error("You cannot nominate.");
    const target = personByTarget(state, action.targetId);
    if (!target?.alive) throw new Error("Choose a living player.");
    return;
  }
  if (action.targetId && action.targetId2 && String(action.targetId) === String(action.targetId2)) {
    throw new Error("Pick two different players.");
  }
  const ability = submittedAbility(action);
  const skip = Boolean(action.skip || action.targetId === "skip");
  if (ability === "syndShield") {
    if (state.phase !== "ashFall" || !player.alive || !player.syndShield) throw new Error("That action is not available.");
    return;
  }
  if (ability === "lastShot") {
    if (!canLastShot(state, player)) throw new Error("That action is not available.");
    const target = personByTarget(state, action.targetId);
    if (!target?.alive || target.id === player.id) throw new Error("Choose another living player.");
    return;
  }
  if (ability === "invites") {
    if (state.phase !== "lumination" || !holdsInvite(state, player)) throw new Error("That action is not available.");
    const allowed = new Set(legalDayMoves(state, player).filter((move) => move.action === "invite").map((move) => move.target));
    const ids = Array.isArray(action.ids) ? action.ids : [];
    for (const id of ids) {
      const target = personByTarget(state, id);
      if (!target || !allowed.has(target.name)) throw new Error("That action is not available.");
    }
    return;
  }
  if (state.phase === "ashFall") {
    if (!player.alive) throw new Error("That action is not available.");
    const moves = legalAshMoves(state, player);
    const wanted = ability === "inheritedKill" ? "inheritedKill" : ability;
    const pool = moves.filter((move) => move.action === wanted);
    if (!pool.length) throw new Error("That action is not available.");
    if (skip) {
      if (!pool.some((move) => move.skip)) throw new Error("That action is not available.");
      return;
    }
    const target = personByTarget(state, action.targetId);
    if (!target) throw new Error("That action is not available.");
    if (wanted === "parallax" || wanted === "swap") {
      const target2 = personByTarget(state, action.targetId2);
      if (!target2 || target.id === target2.id) throw new Error("That action is not available.");
      if (!pool.some((move) => move.target === target.name && move.target2 === target2.name)) throw new Error("That action is not available.");
      return;
    }
    if (!pool.some((move) => move.target === target.name)) throw new Error("That action is not available.");
    return;
  }
  if (state.phase === "lumination") {
    if (!player.alive) throw new Error("That action is not available.");
    const moves = legalDayMoves(state, player);
    const pool = moves.filter((move) => move.action === ability);
    if (!pool.length) throw new Error("That action is not available.");
    if (skip) {
      if (!pool.some((move) => move.skip)) throw new Error("That action is not available.");
      return;
    }
    const target = personByTarget(state, action.targetId);
    if (!target) throw new Error("That action is not available.");
    if (ability === "question") {
      if (!action.roleId || !pool.some((move) => move.target === target.name && move.role === action.roleId)) {
        throw new Error("That action is not available.");
      }
      return;
    }
    if (ability === "summon") {
      const target2 = personByTarget(state, action.targetId2);
      if (!target2 || target.id === target2.id) throw new Error("That action is not available.");
      if (!pool.some((move) => move.target === target.name && move.target2 === target2.name)) throw new Error("That action is not available.");
      return;
    }
    if (!pool.some((move) => move.target === target.name)) throw new Error("That action is not available.");
    return;
  }
  throw new Error("That action is not available.");
}

function submit(state, action) {
  const player = state.players.find((p) => p.id === action.playerId);
  if (!player) throw new Error("Unknown player.");
  if (action.kind === "statement") throw new Error("There is no public statement.");
  const pendingAbility = submittedAbility(action);
  if (state.phase !== "ashFall" && pendingAbility && actionLocked(state, player, pendingAbility)) {
    throw new Error("Action submitted.");
  }
  assertLegalSubmit(state, player, action);
  if (action.kind === "nomination") {
    if ((state.nominations || {})[player.id]) throw new Error("Nomination submitted.");
    return refreshBallot(castNomination(state, player.id, action.targetId));
  }
  const script = {
    player: player.id,
    action: action.ability || action.kind,
    target: action.targetId && action.targetId !== "skip" ? action.targetId : undefined,
    target2: action.targetId2 || undefined,
    skip: Boolean(action.skip || action.targetId === "skip"),
    role: action.roleId,
    accept: action.accept,
    ids: action.ids,
  };
  if (script.action === "invites" && Array.isArray(action.ids)) {
    if (actionLocked(state, player, "invites")) throw new Error("Action submitted.");
    const sub = {
      id: `invite-${player.id}-${state.round}`,
      round: state.round,
      phase: "lumination",
      playerId: player.id,
      roleId: player.roleId,
      label: "Syndic invite",
      targets: action.ids.slice(),
      skip: action.ids.length === 0,
      extra: "",
    };
    const actions = (state.actions || []).filter((item) => !(item.playerId === player.id && item.round === state.round && item.phase === "lumination" && item.label === "Syndic invite"));
    return addLog({ ...state, actions: actions.concat([sub]) }, player.name + " submitted a Syndic invite. Nothing is applied until the day is resolved.");
  }
  if (script.action === "scar") script.action = "dayKill";
  if (script.target && script.target2 && String(script.target) === String(script.target2)) {
    throw new Error("Pick two different players.");
  }
  if (script.action === "reveal" || script.action === "recruit-shield") {
    if (script.action === "recruit-shield") return applyScriptAction(state, { player: player.id, action: "syndShield", on: true });
    throw new Error("That action is not on this role's screen.");
  }
  if (script.action === "night") script.action = action.ability;
  if (script.action === "syndShield" && player.syndShieldArmed) throw new Error("Action submitted.");
  let working = state;
  if (state.phase === "ashFall" && script.action !== "syndShield") {
    working = {
      ...state,
      actions: (state.actions || []).filter((item) => !(item.playerId === player.id && item.round === state.round && item.phase === "ashFall" && !/shield/i.test(item.label || ""))),
    };
  } else if (actionLocked(state, player, script.action)) {
    throw new Error("Action submitted.");
  }
  return applyScriptAction(working, script);
}

function beginGame(state) {
  if (!state.dealt || state.phase !== "setup") throw new Error("Deal roles before the first Ash Fall.");
  if (soulboundRequired(state) && !hasSoulboundPair(state)) {
    throw new Error("Soulbound is required in every game with 10 or more players. Place a pair before Ash Fall.");
  }
  return startRound(state, true);
}

function advance(state, action = {}) {
  if (state.pendingParadoxFlip) throw new Error("Enter the Paradox coin first.");
  if (state.gmEnded || state.winner) throw new Error("The game is over.");
  if (state.phase === "setup") return finishPhase(state, beginGame(state));
  if (state.phase === "ashFall") {
    const aliveBefore = new Set(state.players.filter((p) => p.alive).map((p) => p.id));
    let next = resolveAshFall({ ...state, holdWin: true });
    const died = state.players.filter((p) => aliveBefore.has(p.id) && !next.players.find((q) => q.id === p.id)?.alive).map((p) => p.name);
    const list = [...((state.nightDeaths || {})[String(state.round)] || [])];
    for (const name of died) if (!list.includes(name)) list.push(name);
    next = {
      ...next,
      holdWin: true,
      nightDeaths: { ...(next.nightDeaths || {}), [String(state.round)]: list },
      publicNotices: tonightNotice(next.publicNotices, list),
    };
    return finishPhase(state, next);
  }
  if (state.phase === "lumination") {
    let next = resolveLumination(state);
    if (!Object.keys(next.nominations || {}).length) next = { ...next, nominees: [] };
    next = { ...next, ballotLocked: false, lastShotWindow: false };
    return stampDawnLiving(finishPhase(state, next));
  }
  if (state.phase === "dawnAccord") {
    if (state.lastShotWindow) {
      if (!action.skipLastShot && !lastShotTaken(state)) throw new Error("Wait for the Sunmark Shooter's last shot, or skip it.");
      return finishPhase(state, closeDawnAccord({ ...state, lastShotWindow: false }));
    }
    if (!state.ballotLocked) throw new Error("Close nominations before voting.");
    const pending = pendingTallyVoters(state);
    if (pending.length && !action.confirmClose) {
      throw new Error("Waiting on votes: " + pending.map((player) => player.name).join(", ") + ".");
    }
    let next = state;
    if (pending.length && action.confirmClose) {
      const votes = { ...(state.votes || {}) };
      for (const player of pending) votes[player.id] = player.alive ? "skip" : "SAVE";
      next = { ...state, votes };
      next = addLog(next, "GM closed voting early. Missing living votes count as skips, and missing dead votes are saved.");
    }
    next = computeDawnBallot(next);
    const board = tallies(next);
    const max = board.length ? Math.max(...board.map((row) => row.votes)) : 0;
    const top = board.filter((row) => row.votes === max);
    if (max > 0 && top.length === 1 && top[0].id !== NO_EXEC) next = executeNominee(next, top[0].id);
    else next = executeNominee(next, NO_EXEC);
    if (needsLastShot(next)) {
      return finishPhase(state, { ...next, lastShotWindow: true, phase: "dawnAccord" });
    }
    return finishPhase(state, closeDawnAccord(next));
  }
  throw new Error("There is nothing to resolve.");
}

function menuFor(state, player) {
  if (!player || state.winner) return [];
  if (!player.alive) {
    const items = [];
    if (canLastShot(state, player)) {
      items.push({
        id: "lastShot",
        ability: "lastShot",
        kind: "target",
        label: "Fire one last Sunmark shot",
        targets: state.players.filter((p) => p.alive && p.id !== player.id).map((p) => ({ id: p.id, name: p.name })),
      });
    }
    if (state.phase === "dawnAccord" && state.ballotLocked && !state.lastShotWindow && isDeadFinalVoter(state, player)) {
      if (summonedPersonalVoteBlocked(state, player)) {
        items.push({ id: "vote", kind: "note", text: "Summoned this Accord. Your personal final vote stays unspent." });
      } else {
        const options = (state.nominees || []).filter(Boolean).map((id) => ({
          id,
          name: id === NO_EXEC ? "No execution" : state.players.find((p) => p.id === id)?.name || id,
        }));
        options.push({ id: "skip", name: "Skip" });
        options.push({ id: "SAVE", name: "Save my final vote" });
        const cast = (state.votes || {})[player.id];
        if (cast) {
          items.push({ id: "vote", kind: "note", text: cast === "SAVE" ? "Final vote saved" : cast === "skip" ? "Skipped" : "Vote submitted" });
        } else if (deadVoteBlockedNow(state, player)) {
          items.push({ id: "vote-max", kind: "note", text: "Max votes reached. You keep your final vote." });
          items.push({
            id: "vote",
            kind: "vote",
            label: "Skip or save your final vote",
            targets: [{ id: "skip", name: "Skip" }, { id: "SAVE", name: "Save my final vote" }],
          });
        } else {
          items.push({ id: "vote", kind: "vote", label: "Cast your final vote", targets: options });
        }
      }
    }
    if (pendingSyndicInvite(state, player)) items.push({ id: "invite", kind: "invite", label: "Syndicate invite", from: "The Syndic" });
    return items;
  }
  const items = [];
  if (state.phase === "ashFall") {
    const moves = legalAshMoves(state, player);
    const groups = new Map();
    for (const move of moves) {
      const key = move.inherited ? "inheritedKill" : move.action;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(move);
    }
    for (const [key, group] of groups) {
      const allowSkip = group.some((m) => m.skip);
      const targets = [];
      const seen = new Set();
      for (const move of group) {
        if (move.skip || !move.target) continue;
        const person = state.players.find((p) => p.name === move.target);
        if (!person || seen.has(person.id)) continue;
        seen.add(person.id);
        targets.push({ id: person.id, name: person.name });
      }
      const two = key === "parallax" || key === "swap";
      const choice = nightChoice(state, player, key);
      items.push({
        id: key,
        ability: key,
        kind: two ? "targets2" : "target",
        label: labelFor(key, player),
        allowSkip,
        targets,
        pairs: two ? group.filter((m) => m.target && m.target2).slice(0, 40).map((m) => ({ target: m.target, target2: m.target2 })) : undefined,
        lockedIn: choice,
      });
    }
    if (player.syndShield) {
      items.push(player.syndShieldArmed
        ? { id: "syndShield", kind: "note", text: "Action submitted" }
        : { id: "syndShield", ability: "syndShield", kind: "button", label: "Raise your one-time syndicate shield" });
    }
  }
  if (state.phase === "lumination" && player.alive) {
    const moves = legalDayMoves(state, player);
    if (!moves.length && phaseActions(state, player).length) {
      items.push({ id: "day-done", kind: "note", text: "Action submitted" });
    }
    const byAction = new Map();
    for (const move of moves) {
      if (!byAction.has(move.action)) byAction.set(move.action, []);
      byAction.get(move.action).push(move);
    }
    for (const [key, group] of byAction) {
      if (key === "invite") {
        items.push(lockedItem({
          id: "invites",
          ability: "invites",
          kind: "multi",
          label: "Invite to the syndicate",
          targets: uniqueTargets(state, group),
        }, actionLocked(state, player, "invites"), "Action submitted"));
        continue;
      }
      if (key === "question") {
        items.push(lockedItem({
          id: "question",
          ability: "question",
          kind: "question",
          label: "Ask if a player holds a role",
          allowSkip: true,
          targets: uniqueTargets(state, group),
          roles: ROLES.map((r) => ({ id: r.id, name: r.name })),
        }, actionLocked(state, player, "question"), "Action submitted"));
        continue;
      }
      items.push(lockedItem({
        id: key === "dayKill" ? "scar" : key,
        ability: key,
        kind: key === "summon" ? "targets2" : "target",
        label: labelFor(key, player),
        allowSkip: group.some((m) => m.skip),
        targets: uniqueTargets(state, group, key === "summon"),
      }, actionLocked(state, player, key), "Action submitted"));
    }
  }
  if (state.phase === "dawnAccord" && state.lastShotWindow && canLastShot(state, player)) {
    items.push({
      id: "last-shot",
      ability: "lastShot",
      kind: "target",
      label: "Fire your last Sunmark shot",
      targets: state.players.filter((p) => p.alive && p.id !== player.id).map((p) => ({ id: p.id, name: p.name })),
    });
  }
  if (state.phase === "dawnAccord" && !state.lastShotWindow) {
    if (player.alive && !state.ballotLocked) {
      items.push((state.nominations || {})[player.id]
        ? { id: "nomination", kind: "note", text: "Nomination submitted" }
        : {
          id: "nomination",
          kind: "target",
          label: "Nominate",
          targets: state.players.filter((p) => p.alive).map((p) => ({ id: p.id, name: p.name })),
        });
    }
    if (state.ballotLocked) {
      const options = (state.nominees || []).filter(Boolean).map((id) => ({
        id,
        name: id === NO_EXEC ? "No execution" : state.players.find((p) => p.id === id)?.name || id,
      }));
      if (player.alive) options.push({ id: "skip", name: "Skip" });
      else if (player.finalVoteAvailable) {
        options.push({ id: "skip", name: "Skip" });
        options.push({ id: "SAVE", name: "Save my final vote" });
      }
      if (player.alive || player.finalVoteAvailable) {
        const cast = (state.votes || {})[player.id];
        if (!player.alive && deadVoteBlockedNow(state, player) && !cast) {
          items.push({ id: "vote", kind: "note", text: "Max votes reached" });
        } else {
          items.push(cast
            ? { id: "vote", kind: "note", text: "Vote submitted" }
            : { id: "vote", kind: "vote", label: player.alive ? "Vote" : "Cast your final vote", targets: options });
        }
      }
    }
  }
  if (pendingSyndicInvite(state, player)) items.push({ id: "invite", kind: "invite", label: "Syndicate invite", from: "The Syndic" });
  return items;
}

function uniqueTargets(state, group, dead = false) {
  const pool = dead ? state.players.filter((p) => !p.alive) : null;
  const names = new Set();
  for (const move of group) {
    if (move.target) names.add(move.target);
    if (move.target2) names.add(move.target2);
  }
  return [...names].map((name) => {
    const person = state.players.find((p) => p.name === name);
    return person ? { id: person.id, name: person.name } : null;
  }).filter(Boolean).concat(pool ? [] : []);
}

function labelFor(key, player) {
  if (key === "check") {
    const role = player?.tempRoleId || player?.roleId || "";
    if (role === "the-silent-hand") return "Silence a player's vote";
    if (role === "the-watching-eye") return "Check for the Ash Touched player";
    if (role === "the-foresight-elder") return "Check whether a player is Lumen or Ashen";
    if (role === "the-integrity-warden") return "Check for Ash Touched or Mire Touched";
    if (role === "the-failsafe") return "Cancel a player's ability";
    if (role === "the-shadow-blade") return "Check for The Ashen Tyrant";
    return "Night check";
  }
  const labels = {
    kill: "Night kill, or skip",
    inheritedKill: "Night kill, or skip",
    poison: "Poison a non-Ashen, or skip",
    shield: "Shield a player",
    parallax: "Compare two players",
    swap: "Swap two other players",
    shot: "Declare a Sunmark shot",
    dayKill: "Secret day kill",
    summon: "Summon two Remnants",
    question: "Ask a question",
  };
  return labels[key] || key;
}

function publicPlayer(p) {
  return { id: p.id, name: p.name, alive: p.alive };
}

function rolePublic(role) {
  return { id: role.id, name: role.name, team: role.team, short: role.short, ability: role.ability };
}

export function viewFor(state, viewer, extras) {
  const catalogue = ROLES.map(rolePublic);
  const base = {
    phase: state.winner ? "ended" : state.phase,
    phaseLabel: state.winner ? "Ended" : state.dealt && state.phase === "setup" ? "Roles dealt" : phaseLabel(state.phase),
    round: state.round,
    dealt: state.dealt,
    winner: state.winner || null,
    winReason: state.winner ? winnerLabel(state.winner) : "",
    seats: state.dealt ? state.players.map(publicPlayer) : state.setupNames.map((name, i) => ({ id: "seat" + i, name, alive: true })),
    statements: [],
    nominations: Object.entries(state.nominations || {}).map(([by, target]) => ({
      byName: state.players.find((p) => p.id === by)?.name,
      targetName: state.players.find((p) => p.id === target)?.name,
    })),
    ballot: state.phase === "dawnAccord"
      ? (state.nominees || []).filter(Boolean).map((id) => ({ id, name: id === NO_EXEC ? "No execution" : state.players.find((p) => p.id === id)?.name || id }))
      : null,
    publicLog: (state.publicNotices || []).map((text, i) => ({ id: "pub" + i, text })),
    timer: presentTimer(state),
    recap: state.winner ? buildRecap(state) : undefined,
    catalogue,
    reveal: state.winner
      ? state.players.map((p) => ({ id: p.id, name: p.name, roleId: p.roleId, roleName: roleOf(p.roleId).name, alignment: p.team.toLowerCase(), alive: p.alive }))
      : null,
    code: extras.code,
    rulebook: rulebookFor(
      state.dealt ? state.players.length : state.setupNames.length,
      state.dealt ? state.dealtCounts || countTeams(state.players) : null,
    ),
    soulboundRequired: Boolean(state.dealt && soulboundRequired(state)),
    soulboundPlaced: Boolean(state.dealt && hasSoulboundPair(state)),
    voteProgress: voteProgress(state),
  };
  if (viewer.kind === "gm") {
    const cut = state.dealt ? cutoffInfo(state) : null;
    return {
      ...base,
      kind: "gm",
      nightOfPeace: state.nightOfPeace,
      settings: {
        cutoff: state.testCutoff75 === true,
        testCutoff75: state.testCutoff75 === true,
        atFalsePct: state.atFalsePct,
        unalignedPick: state.unalignedPick,
        ashenPick: state.ashenPick === 3 || state.ashenPick === 4 ? state.ashenPick : -1,
        unalignedWide: state.unalignedWide === 1 || state.unalignedWide === 2 ? state.unalignedWide : -1,
        designDefaults: state.designDefaults || {},
        automate: state.automate === true,
      },
      ashfallSummary: ashfallSummary(state),
      nightActions: nightSheet(state),
      checklist: actionChecklist(state),
      nightProgress: nightProgress(state),
      intentLog: logBook(state).current,
      logArchive: logBook(state).archive,
      votes: voteRows(state),
      pendingDeadVotes: pendingDeadVoters(state).map((player) => player.name),
      pendingLivingVotes: pendingLivingVoters(state).map((player) => player.name),
      defaults: DESIGN_DEFAULTS,
      cutoff: cut,
      block: state.pendingParadoxFlip ? { type: "coin", name: state.players.find((p) => p.roleId === "the-luminary-paradox")?.name || "The Luminary Paradox" } : null,
      roleEdit: Boolean(state.dealt && state.phase === "setup" && !state.winner && !state.gmEnded),
      roleWarning: state.roleWarning || "",
      roleChoices: ROLES.map((role) => {
        const holder = state.players.find((p) => p.roleId === role.id);
        return { id: role.id, name: role.name, team: role.team, dealt: Boolean(holder), holder: holder?.name || "" };
      }),
      players: state.players.map((p) => ({
        ...publicPlayer(p),
        roleId: p.roleId,
        roleName: shownRoleName(state, p, p.roleId),
        alignment: p.team,
        paradoxForm: paradoxFormOf(state, p),
        ashTouched: p.ashTouched,
        poisoned: p.mireTouched,
        mireTouched: p.mireTouched,
        poisonCount: p.poisonCount,
        shield: p.shielded,
        voided: p.voteSilenced,
        syndicate: p.syndicateMember,
        soulboundWith: state.players.find((o) => o.id === p.soulboundWith)?.name || "",
        converted: paradoxFormOf(state, p) === "ashen" || (p.roleId === "the-luminary-paradox" && state.paradoxConverted),
        holdsKill: state.successorId === p.id || (p.roleId === "the-ashen-tyrant" && !state.tyrantHasDied),
        echoCopy: state.echoCopyRoleId && p.roleId === "the-echo-thief" ? roleOf(state.echoCopyRoleId).name : "",
        charges: p.charges,
        abilityUse: abilityUse(state, p),
        gmNotes: p.gmNotes || "",
        gmMire: Boolean(p.gmMire),
        inbox: state.results.filter((r) => r.playerId === p.id).map((r) => ({ text: r.text })),
      })),
      log: state.log.map((l) => ({ id: l.id, text: l.text, secret: true })),
      chats: extras.chats,
      ballotLocked: Boolean(state.ballotLocked),
      lastShotWindow: Boolean(state.lastShotWindow),
      tallies: state.phase === "dawnAccord" ? tallies(state) : [],
      reminders: buildReminders(state),
      suggestedWinner: state.suggestedWinner || null,
      suggestedReason: state.suggestedReason || "",
    };
  }
  const self = state.players.find((p) => p.id === viewer.playerId);
  if (!self) {
    return {
      ...base,
      kind: "player",
      you: { id: viewer.playerId, name: viewer.name || "Player", alive: true, roleId: null, inbox: [], notes: "" },
      menu: [],
      chats: chatsFor(extras.chats, null, viewer),
      publicLog: playerPublicLog(state),
    };
  }
  const role = roleOf(self.roleId);
  const facing = paradoxFacing(state, self, role);
  const teammates = self.team === "Ashen" ? state.players.filter((p) => p.team === "Ashen" && p.id !== self.id).map((p) => p.name) : null;
  return {
    ...base,
    kind: "player",
    you: {
      id: self.id,
      name: self.name,
      alive: self.alive,
      roleId: self.roleId,
      roleName: facing.roleName,
      alignment: self.team,
      ability: facing.ability,
      short: facing.short,
      win: facing.win,
      paradoxForm: facing.form,
      charges: role.charged ? self.charges : null,
      abilityUse: abilityUse(state, self),
      summary: role.ability,
      inbox: scrubMindInbox(state, self),
      notes: self.notes || "",
      teammates,
      won: seatWon(state, self),
      echo: self.roleId === "the-echo-thief" ? (state.echoCopyRoleId ? roleOf(state.echoCopyRoleId).name : "") : null,
      effective: self.tempRoleId ? roleOf(self.tempRoleId).name : "",
    },
    menu: menuFor(state, self),
    mindList: self.roleId === "the-ashen-mind" ? mindRoster(state) : undefined,
    reveal: mindReveal(base.reveal, self, state),
    chats: chatsFor(extras.chats, self, { ...viewer, summonedIds: state.summonedIds || [], round: state.round, summonOpen: summonChatOpen(state, self) }),
    publicLog: playerPublicLog(state),
    summonChat: summonChatOpen(state, self),
  };
}

function mindReveal(reveal, self, state) {
  if (!reveal || self.roleId !== "the-ashen-mind") return reveal;
  const byId = new Map(mindRoster(state).map((row) => [row.id, row]));
  return reveal.map((row) => {
    const cover = byId.get(row.id);
    if (!cover) return row;
    return { ...row, roleId: cover.roleId, roleName: cover.roleName, alignment: roleOf(cover.roleId).team.toLowerCase() };
  });
}

function chatsFor(chats, self, viewer) {
  return (chats || []).filter((c) => {
    if (c.channel === "summon") {
      if (!self || !viewer.summonOpen) return false;
      if (Number(c.round) !== Number(viewer.round)) return false;
      const necro = self.alive && (self.roleId === "the-necroreclaimer" || self.tempRoleId === "the-necroreclaimer");
      return necro || (viewer.summonedIds || []).includes(self.id);
    }
    if (c.channel === "ashen") return false;
    if (c.channel !== "gm") return false;
    if (self && c.playerId === self.id) return true;
    if (!self && viewer.playerId && c.playerId === viewer.playerId) return true;
    if (viewer.name && c.seatName === viewer.name) return true;
    return false;
  });
}

function lockedItem(item, locked, text) {
  if (!locked) return item;
  return { id: item.id, kind: "note", text };
}

function phaseActions(state, player) {
  return (state.actions || []).filter((a) => a.playerId === player.id && a.round === state.round && a.phase === state.phase);
}

function actionLocked(state, player, kind) {
  const acts = phaseActions(state, player);
  if (kind === "inheritedKill") return acts.some((a) => a.label.includes("Inherited"));
  if (kind === "kill") return acts.some((a) => /kill/i.test(a.label) && !a.label.includes("Inherited") && !a.label.includes("Red Scar"));
  if (kind === "poison") return acts.some((a) => a.label.includes("Mirebane") || a.label.includes("poison"));
  if (kind === "shield") return acts.some((a) => a.label.includes("shield"));
  if (kind === "check") return acts.some((a) => /check|Warden|Eye|Failsafe|Silent Hand|Foresight/i.test(a.label));
  if (kind === "parallax") return acts.some((a) => a.label.includes("Parallax"));
  if (kind === "swap") return acts.some((a) => a.label.includes("swap") || a.label.includes("Catalyst"));
  if (kind === "question") return acts.some((a) => a.label.includes("Self Known"));
  if (kind === "shot") return acts.some((a) => a.label.includes("Sunmark shot"));
  if (kind === "dayKill" || kind === "scar") return acts.some((a) => a.label.includes("Red Scar"));
  if (kind === "summon") return acts.some((a) => a.label.toLowerCase().includes("summon"));
  if (kind === "invites" || kind === "invite") return acts.some((a) => a.label.includes("Syndic invite"));
  if (kind === "syndShield") return Boolean(player.syndShieldArmed);
  return false;
}

function refreshBallot(state) {
  const counts = {};
  for (const player of state.players) {
    const target = (state.nominations || {})[player.id];
    if (!target) continue;
    const weight = nominationWeight(state, player);
    if (weight <= 0) continue;
    const person = state.players.find((p) => p.id === target);
    if (!person?.alive) continue;
    counts[target] = (counts[target] || 0) + weight;
  }
  const ranked = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
  let nominees = ranked.length <= 3 ? ranked.slice() : ranked.filter((id) => counts[id] >= counts[ranked[2]]);
  if (nominees.length < 3 && !nominees.includes(NO_EXEC)) nominees = nominees.concat([NO_EXEC]);
  const bits = [];
  for (const player of state.players) {
    const target = (state.nominations || {})[player.id];
    if (!target) continue;
    const person = state.players.find((p) => p.id === target);
    if (person) bits.push(player.name + " → " + person.name);
  }
  const line = "Nominations: " + (bits.length ? bits.join("; ") : "none counted") + ".";
  const notices = (state.publicNotices || []).filter((text) => !String(text).startsWith("Nominations:"));
  return { ...state, nominees, publicNotices: notices.concat([line]) };
}

function personName(state, id) {
  return state.players.find((p) => p.id === id)?.name || "someone";
}

function plainAction(state, action) {
  const actor = state.players.find((p) => p.id === action.playerId);
  if (!actor) return action.label || "An action was submitted.";
  const who = `${actor.name} (${roleOf(actor.roleId).name})`;
  const names = (action.targets || []).map((id) => personName(state, id));
  if (action.skip) return `${who} is skipping.`;
  const label = action.label || "";
  if (label.includes("Integrity Warden")) return `${who} is checking whether ${names[0]} is Ash Touched or Mire Touched.`;
  if (label.includes("Foresight")) return `${who} is checking whether ${names[0]} is Lumen or Ashen. Unaligned players appear as Ashen.`;
  if (label.includes("Watching Eye")) return `${who} is checking whether ${names[0]} is the Ash Touched player.`;
  if (label.includes("Shadow Blade check")) return `${who} is checking whether ${names[0]} is The Ashen Tyrant.`;
  if (label.includes("Failsafe")) return `${who} is cancelling ${names[0]}'s ability.`;
  if (label.includes("Silent Hand")) return `${who} is silencing ${names[0]}'s vote.`;
  if (label.includes("Parallax")) return `${who} is comparing ${names[0]} and ${names[1]}.`;
  if (label.includes("Catalyst") || label.includes("swap")) return `${who} is swapping the abilities of ${names[0]} and ${names[1]}.`;
  if (label.includes("Mirebane") || label.includes("poison")) return `${who} is poisoning ${names[0]}.`;
  if (label.includes("shield")) return `${who} is shielding ${names[0]}.`;
  if (label.includes("Sunmark")) return `${who} is declaring a shot at ${names[0]}.`;
  if (label.includes("Red Scar")) return `${who} is using a secret day kill on ${names[0]}.`;
  if (label.includes("Self Known")) return `${who} is asking a private question${action.extra ? `: ${action.extra}` : ""}.`;
  if (label.toLowerCase().includes("summon")) return `${who} is summoning ${names[0]} and ${names[1]}.`;
  if (label.includes("Syndic invite")) return `${who} invited ${names.length ? names.join(", ") : "nobody"} to the syndicate.`;
  if (label.includes("Luminary Paradox")) return `${who} is marking ${names[0]} for the Paradox night kill.`;
  if (/kill/i.test(label)) return `${who} is marking ${names[0]} for a night kill.`;
  return `${who} submitted ${label}.`;
}

function projectAction(state, action) {
  if (action.skip) return "No effect from a skip.";
  const label = action.label || "";
  const target = state.players.find((p) => p.id === action.targets?.[0]);
  const kill = /kill/i.test(label) && target;
  if (kill && (target.roleId === "the-lumen-guard" || target.tempRoleId === "the-lumen-guard")) {
    return `${target.name} would not die. The Lumen Guard is immune to everything except execution.`;
  }
  if (kill && target.shielded) return `${target.name} is shielded, so this kill would not land.`;
  if (kill) return `${target.name} would die if nothing stops this kill.`;
  if ((label.includes("Mirebane") || label.includes("poison")) && target) {
    return `${target.name} would take a poison mark. Three successful poisons cause death on a later night.`;
  }
  if (label.includes("shield") && target) return `${target.name} would be shielded for this night and the following day.`;
  return "The private result is not applied until you resolve.";
}

function sheetPhase(state) {
  if (state.phase === "ashFall" || state.phase === "lumination") return state.phase;
  return "";
}

function ashfallSummary(state) {
  const phase = sheetPhase(state);
  if (!state.dealt || !phase) return null;
  const acts = (state.actions || []).filter((a) => a.round === state.round && a.phase === phase);
  return {
    headline: phase === "lumination"
      ? "Day summary. Nothing here has been applied."
      : "Ashfall summary. Nothing here has been applied.",
    lines: acts.map((a) => {
      const actor = state.players.find((p) => p.id === a.playerId);
      return {
        id: a.id,
        playerId: a.playerId,
        actorName: actor?.name || "Player",
        text: plainAction(state, a),
        projection: projectAction(state, a),
        playerNote: ownActionNote(state, actor, a),
      };
    }),
  };
}

const PHASE_REMINDERS = {
  ashFall: {
    generic: false,
    items: [
      "Begin Ash Fall (first night if still in setup).",
      "Apply actions for this Ash Fall. Players who have no action may be omitted.",
      "Resolve the night.",
    ],
  },
  lumination: {
    generic: false,
    items: [
      "Apply daytime actions.",
      "Resolve the day and move to the Dawn Accord.",
    ],
  },
  dawnAccord: {
    generic: false,
    items: [
      "Each living player makes one nomination.",
      "The top 3 nominees go on the ballot. If several players tie for the last seat, they all go on.",
      "No execution is added only if fewer than 3 unique living players were nominated.",
      "Most votes wins. A tie means no execution.",
    ],
  },
};

function checklistText(state, item) {
  if (item.skip) return "Skip";
  const names = (item.targets || []).map((id) => personName(state, id)).filter((name) => name && name !== "someone");
  return names.length ? `${item.label || "Action"} → ${names.join(" and ")}` : (item.label || "Action");
}

function actionChecklist(state) {
  const notes = PHASE_REMINDERS[state.phase];
  if (!state.dealt || !notes) return null;
  const reminders = notes.items.map((text, index) => ({ id: `remind-${state.phase}-${index}`, text }));
  if (state.phase !== "ashFall" && state.phase !== "lumination") {
    return { phase: state.phase, round: state.round, generic: notes.generic, reminders, rows: [] };
  }
  const acts = (state.actions || []).filter((item) => item.round === state.round && item.phase === state.phase);
  const submitted = new Set(acts.map((item) => item.playerId));
  const rows = acts.map((item) => {
    const actor = state.players.find((player) => player.id === item.playerId);
    return {
      id: item.id,
      playerId: item.playerId,
      playerName: actor?.name || "Player",
      roleName: actor ? roleOf(actor.roleId).name : "",
      text: checklistText(state, item),
      status: "submitted",
    };
  });
  for (const player of state.players) {
    if (!player.alive || submitted.has(player.id)) continue;
    const moves = state.phase === "ashFall" ? legalAshMoves(state, player) : legalDayMoves(state, player);
    const shieldWaiting = state.phase === "ashFall" && player.syndShield && !player.syndShieldArmed;
    if (!moves.length && !shieldWaiting) continue;
    rows.push({
      id: `wait-${player.id}`,
      playerId: player.id,
      playerName: player.name,
      roleName: roleOf(player.roleId).name,
      text: "waiting",
      status: "waiting",
    });
  }
  return { phase: state.phase, round: state.round, generic: notes.generic, reminders, rows };
}

function nightSheet(state) {
  const phase = sheetPhase(state);
  if (!phase) return [];
  return (state.actions || []).filter((a) => a.round === state.round && a.phase === phase).map((a) => {
    const actor = state.players.find((p) => p.id === a.playerId);
    return {
      id: a.id,
      playerId: a.playerId,
      playerName: actor?.name || "",
      roleName: actor ? roleOf(actor.roleId).name : "",
      plain: plainAction(state, a),
      skip: Boolean(a.skip),
      voided: Array.isArray(a.voidedTargets) && a.voidedTargets.length > 0,
      targets: a.targets || [],
    };
  });
}

function logBook(state) {
  const groups = new Map();
  for (const action of state.actions || []) {
    if (action.phase === "dawnAccord") continue;
    const key = `${action.round}:${action.phase}`;
    if (!groups.has(key)) groups.set(key, { round: action.round, phase: action.phase, lines: [] });
    groups.get(key).lines.push(plainAction(state, action));
  }
  for (const [round, died] of Object.entries(state.nightDeaths || {})) {
    const key = `${round}:ashFall`;
    if (!groups.has(key)) groups.set(key, { round: Number(round), phase: "ashFall", lines: [] });
    groups.get(key).lines.push(died.length ? "Died: " + died.join(", ") + "." : "Nobody died.");
  }
  for (const entry of state.gmPlainLog || []) {
    const key = `${entry.round}:${entry.phase}`;
    if (!groups.has(key)) groups.set(key, { round: Number(entry.round), phase: entry.phase, lines: [] });
    groups.get(key).lines.push(entry.text);
  }
  const order = { ashFall: 1, lumination: 2, dawnAccord: 3 };
  const title = { ashFall: "Ash Fall", lumination: "Lumination", dawnAccord: "Dawn Accord" };
  const currentKey = `${state.round}:${state.phase}`;
  const segments = [...groups.values()].sort((a, b) => b.round - a.round || (order[b.phase] || 0) - (order[a.phase] || 0));
  return {
    current: groups.get(currentKey)?.lines || [],
    archive: segments.filter((segment) => `${segment.round}:${segment.phase}` !== currentKey).map((segment) => ({
      id: `${segment.round}:${segment.phase}`,
      title: `${title[segment.phase] || segment.phase} ${segment.round}`,
      lines: segment.lines,
    })),
  };
}

function finishPhase(before, after) {
  const withDeaths = recordDeaths(before.players, after, before.phase, before.round);
  return { ...stampLeaving(before, withDeaths), phaseTimer: null };
}

function startPhaseTimer(state, minutes) {
  if (!state.dealt) throw new Error("Deal first.");
  if (state.gmEnded || state.winner) throw new Error("The game is over.");
  const length = Number(minutes);
  if (!Number.isFinite(length) || length <= 0 || length > 180) throw new Error("Choose a length in minutes.");
  const remainingMs = Math.round(length * 60 * 1000);
  return {
    ...state,
    phaseTimer: {
      phase: state.phase,
      round: state.round,
      status: "running",
      endsAt: Date.now() + remainingMs,
      remainingMs,
      durationMs: remainingMs,
    },
  };
}

function pausePhaseTimer(state) {
  const timer = activeTimer(state);
  if (!timer || timer.status !== "running") throw new Error("The timer is not running.");
  const remainingMs = Math.max(0, timer.endsAt - Date.now());
  return {
    ...state,
    phaseTimer: { ...timer, status: remainingMs === 0 ? "expired" : "paused", endsAt: null, remainingMs },
  };
}

function resumePhaseTimer(state) {
  const timer = activeTimer(state);
  if (!timer || timer.status !== "paused") throw new Error("The timer is not paused.");
  return {
    ...state,
    phaseTimer: { ...timer, status: "running", endsAt: Date.now() + timer.remainingMs },
  };
}

function addPhaseTimer(state, seconds) {
  const timer = activeTimer(state);
  if (!timer || (timer.status !== "running" && timer.status !== "paused")) throw new Error("Start a timer first.");
  const extra = Number(seconds) * 1000;
  if (!Number.isFinite(extra) || extra <= 0) throw new Error("Choose how much time to add.");
  const durationMs = (timer.durationMs || timer.remainingMs || 0) + extra;
  if (timer.status === "paused") {
    return { ...state, phaseTimer: { ...timer, remainingMs: timer.remainingMs + extra, durationMs } };
  }
  const endsAt = timer.endsAt + extra;
  return { ...state, phaseTimer: { ...timer, endsAt, durationMs, remainingMs: Math.max(0, endsAt - Date.now()) } };
}

function activeTimer(state) {
  const timer = state.phaseTimer;
  if (!timer || timer.phase !== state.phase || Number(timer.round) !== Number(state.round)) return null;
  return timer;
}

function presentTimer(state) {
  const timer = activeTimer(state);
  if (!timer) return null;
  const serverNow = Date.now();
  const durationMs = timer.durationMs || timer.remainingMs || 0;
  if (timer.status === "running") {
    const remainingMs = Math.max(0, (timer.endsAt || 0) - serverNow);
    return { status: remainingMs === 0 ? "expired" : "running", remainingMs, durationMs, serverNow };
  }
  if (timer.status === "expired") return { status: "expired", remainingMs: 0, durationMs, serverNow };
  return { status: "paused", remainingMs: Math.max(0, timer.remainingMs || 0), durationMs, serverNow };
}

function whenLabel(phase, round) {
  if (phase === "ashFall") return "Night " + round;
  if (phase === "lumination") return "Day " + round;
  if (phase === "dawnAccord") return "Dawn Accord " + round;
  if (phase === "setup") return "before the first night";
  return "Round " + round;
}

function classifyHow(reason) {
  const text = String(reason || "");
  if (/gm/i.test(text)) return "GM kill";
  if (/execution/i.test(text)) return "execution";
  if (/sunmark|secret day|day kill/i.test(text)) return "day kill";
  return "night kill";
}

function recordDeaths(beforePlayers, after, phase, round) {
  const prev = new Map((beforePlayers || []).map((player) => [player.id, player]));
  const obituary = (after.obituary || []).slice();
  const known = new Set(obituary.map((row) => row.id));
  const logs = (after.log || []).map((line) => line.text);
  for (const player of after.players || []) {
    const was = prev.get(player.id);
    if (!was?.alive || player.alive || known.has(player.id)) continue;
    const died = logs.find((text) => text.startsWith(player.name + " has died ("));
    const bound = logs.find((text) => text.startsWith(player.name + " dies with their Soulbound"));
    let how = phase === "dawnAccord" ? "execution" : phase === "lumination" ? "day kill" : "night kill";
    if (died) {
      const reason = died.slice((player.name + " has died (").length, died.lastIndexOf(")"));
      how = classifyHow(reason);
    } else if (bound) how = "Soulbound";
    obituary.push({ id: player.id, name: player.name, round, phase, when: whenLabel(phase, round), how });
  }
  return { ...after, obituary };
}

function phaseTitle(phase, round) {
  if (phase === "ashFall") return "Ash Fall " + round;
  if (phase === "lumination") return "Lumination " + round;
  if (phase === "dawnAccord") return "Dawn Accord " + round;
  if (phase === "setup") return "Before the first night";
  return (phase || "Phase") + " " + round;
}

function stampLeaving(before, after) {
  const id = `${before.round}:${before.phase}`;
  const chronicle = [...(before.chronicle || [])];
  if (!chronicle.some((segment) => segment.id === id)) {
    const lines = [];
    for (const action of (after.actions || []).filter((item) => item.round === before.round && item.phase === before.phase)) {
      lines.push(plainAction(after, action));
    }
    if (before.phase === "dawnAccord") {
      for (const [by, target] of Object.entries(before.nominations || {})) {
        lines.push(personName(before, by) + " nominated " + personName(before, target) + ".");
      }
      for (const [voter, choice] of Object.entries(before.votes || {})) {
        if (!choice || choice === "SAVE") continue;
        const choiceName = choice === NO_EXEC ? "no execution" : personName(before, choice);
        lines.push(personName(before, voter) + " voted for " + choiceName + ".");
      }
    }
    for (const entry of after.gmPlainLog || []) {
      if (Number(entry.round) === Number(before.round) && entry.phase === before.phase) lines.push(entry.text);
    }
    const deaths = (after.obituary || []).filter((row) => row.round === before.round && row.phase === before.phase);
    for (const death of deaths) lines.push(death.name + " died on " + death.when + " by " + death.how + ".");
    if (before.phase === "ashFall" && deaths.length === 0) lines.push("Nobody died.");
    if (lines.length) chronicle.push({ id, round: before.round, phase: before.phase, title: phaseTitle(before.phase, before.round), lines });
  }
  return { ...after, chronicle, phaseTimer: null };
}

function buildRecap(state) {
  const order = { setup: 0, ashFall: 1, lumination: 2, dawnAccord: 3 };
  const segments = [...(state.chronicle || [])].sort((a, b) => a.round - b.round || (order[a.phase] || 0) - (order[b.phase] || 0));
  return {
    result: winnerLabel(state.winner),
    winner: state.winner,
    players: state.players.map((player) => ({
      id: player.id,
      name: player.name,
      roleId: player.roleId,
      roleName: shownRoleName(state, player, player.roleId),
      alignment: player.team,
      alive: player.alive,
    })),
    deaths: (state.obituary || []).map((row) => ({ name: row.name, when: row.when, how: row.how })),
    segments: segments.map((segment) => ({ title: segment.title, lines: segment.lines })),
    paradox: (state.paradoxLog || []).map((row) => row.text),
  };
}

function tonightNotice(notices, names) {
  const rest = (notices || []).filter((text) => !text.startsWith("Died tonight:") && !text.startsWith("Nobody died tonight."));
  const line = names.length ? "Died tonight: " + names.join(", ") + "." : "Nobody died tonight.";
  return rest.concat([line]);
}

function seatWithRole(player, role) {
  const ashen = role.team === "Ashen";
  return {
    ...player,
    roleId: role.id,
    team: role.team,
    charges: role.charged ? 1 : 0,
    syndicateMember: role.id === "the-syndic",
    ashTouched: ashen ? false : player.ashTouched,
    gmMire: ashen ? false : player.gmMire,
    mireTouched: ashen ? false : player.mireTouched,
    poisonCount: ashen ? 0 : player.poisonCount,
  };
}

function changeRole(state, action) {
  if (!state.dealt) throw new Error("Deal first.");
  if (state.phase !== "setup" || state.gmEnded || state.winner) throw new Error("Roles lock when the first Ash Fall begins.");
  const person = state.players.find((p) => p.id === action.playerId);
  if (!person) throw new Error("Unknown player.");
  const role = ROLES.find((item) => item.id === action.roleId);
  if (!role) throw new Error("Unknown role.");
  if (person.roleId === role.id) return state;
  const other = state.players.find((p) => p.id !== person.id && p.roleId === role.id);
  const previous = ROLES.find((item) => item.id === person.roleId);
  const players = state.players.map((p) => {
    if (p.id === person.id) return seatWithRole(p, role);
    if (other && p.id === other.id) return seatWithRole(p, previous);
    return p;
  });
  const ashen = players.filter((p) => p.team === "Ashen").length;
  const warnings = [];
  if (!players.some((p) => p.roleId === "the-ashen-tyrant")) warnings.push("The Ashen Tyrant is not in the game.");
  if (players.length >= 16 && players.length <= 20 && ashen !== 4) {
    warnings.push("This table has " + ashen + " Ashen. At " + players.length + " players the chart is exactly 4 Ashen.");
  }
  const warning = warnings.join(" ");
  const inPlay = new Set(players.map((p) => p.roleId));
  const forced = {};
  for (const [id, roleId] of Object.entries(state.forcedMindMasks || {})) {
    const holder = players.find((p) => p.id === id);
    if (!holder || !roleOf(holder.roleId).masked || inPlay.has(roleId)) continue;
    forced[id] = roleId;
  }
  const text = other
    ? "GM swapped roles: " + person.name + " is now " + role.name + ", and " + other.name + " is now " + previous.name + "."
    : "GM changed " + person.name + " from " + (previous?.name || "their role") + " to " + role.name + ".";
  let next = setupStartInfo({
    ...state,
    players,
    results: [],
    dealtCounts: countTeams(players),
    roleWarning: warning,
    mindMasks: {},
    forcedMindMasks: forced,
  });
  return pushPlain(next, warning ? text + " Warning: " + warning : text);
}

function paradoxFormOf(state, player) {
  if (!player || player.roleId !== "the-luminary-paradox") return "";
  if (state.paradoxForm === "lumen" || state.paradoxForm === "ashen" || state.paradoxForm === "split") return state.paradoxForm;
  if (state.paradoxConverted && player.team === "Ashen") return "ashen";
  return "split";
}

function shownRoleName(state, player, shownId) {
  if (player.roleId === "the-luminary-paradox" && shownId === player.roleId) {
    const form = paradoxFormOf(state, player);
    if (form === "ashen") return "The Luminary Paradox (full Ashen)";
    if (form === "lumen") return "The Luminary Paradox (full Lumen)";
    return "The Luminary Paradox (split)";
  }
  return roleOf(shownId).name;
}

function paradoxFacing(state, player, role) {
  const form = paradoxFormOf(state, player);
  if (form === "ashen") {
    return {
      roleName: "The Luminary Paradox",
      ability: "You are full Ashen. Each night you choose one other living player to kill, or skip. That kill is submitted like any other night action and resolves when the GM resolves the night. You are immune to Ash Touched and Mire Touched. You win with the Ashen.",
      short: "Full Ashen. A nightly kill. Immune to Ash Touched and Mire Touched.",
      win: "Win with the Ashen.",
      form,
    };
  }
  if (form === "lumen") {
    return {
      roleName: "The Luminary Paradox",
      ability: "You are full Lumen. You do not flip, and you have no nightly kill. You win with the Lumen.",
      short: "Full Lumen. You win with the Lumen.",
      win: "Win with the Lumen.",
      form,
    };
  }
  if (form === "split") {
    return {
      roleName: role.name,
      ability: role.ability,
      short: role.short,
      win: "You are split. You count as Lumen until the GM makes you full Lumen or full Ashen.",
      form,
    };
  }
  return { roleName: role.name, ability: role.ability, short: role.short, win: "", form: "" };
}

function applyParadoxForm(state, form, options = {}) {
  if (!state.dealt) throw new Error("Deal first.");
  if (!["split", "lumen", "ashen"].includes(form)) throw new Error("Choose split, full Lumen, or full Ashen.");
  const person = state.players.find((p) => p.roleId === "the-luminary-paradox");
  if (!person) throw new Error("The Luminary Paradox is not in this game.");
  const ashen = form === "ashen";
  const label = form === "ashen" ? "full Ashen" : form === "lumen" ? "full Lumen" : "split";
  const when = state.phase === "setup" || !state.phase ? "setup" : whenLabel(state.phase, state.round || 0);
  const text = person.name + " (The Luminary Paradox) became " + label + " during " + when + ".";
  const players = state.players.map((p) => {
    if (p.id !== person.id) return p;
    return {
      ...p,
      team: ashen ? "Ashen" : "Lumen",
      ashTouched: ashen ? false : p.ashTouched,
      gmMire: ashen ? false : p.gmMire,
      mireTouched: ashen ? false : p.mireTouched,
      poisonCount: ashen ? 0 : p.poisonCount,
    };
  });
  let next = {
    ...state,
    players,
    paradoxForm: form,
    paradoxConverted: ashen,
    pendingPoisonDeathIds: (state.pendingPoisonDeathIds || []).filter((id) => !(ashen && id === person.id)),
    paradoxLog: [...(state.paradoxLog || []), { when, form, text, round: state.round || 0, phase: state.phase || "setup" }],
  };
  next = pushPlain(next, text);
  if (!options.silent) {
    const told = ashen
      ? "You are full Ashen. You win with the Ashen. Each night you have a kill, submitted like any other night action. You are immune to Ash Touched and Mire Touched."
      : form === "lumen"
        ? "You are full Lumen. You win with the Lumen."
        : "You are split again. You count as Lumen until the GM changes you.";
    next = { ...next, results: [...(next.results || []), { id: "paradox-" + form + "-" + (next.paradoxLog.length), playerId: person.id, text: told }] };
  }
  const checked = checkWins(next, next.phase === "dawnAccord");
  if (checked === next) return { ...next, suggestedWinner: "", suggestedReason: "" };
  return { ...checked, holdWin: next.holdWin };
}

function pushPlain(state, text) {
  const gmPlainLog = [...(state.gmPlainLog || []), { round: state.round || 0, phase: state.phase || "setup", text }];
  return addLog({ ...state, gmPlainLog }, text);
}

function mindRoster(state) {
  const inPlay = new Set(state.players.map((p) => p.roleId));
  const unclaimed = ROLES.map((role) => role.id).filter((id) => !inPlay.has(id)).sort();
  const masked = state.players.filter((p) => roleOf(p.roleId).masked).slice().sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const cover = {};
  masked.forEach((player, index) => {
    cover[player.id] = unclaimed[index % Math.max(unclaimed.length, 1)] || ROLES.find((role) => role.id !== player.roleId).id;
  });
  return state.players.map((player) => {
    const shown = cover[player.id] || player.roleId;
    return { id: player.id, name: player.name, alive: player.alive, roleId: shown, roleName: shownRoleName(state, player, shown) };
  });
}

function scrubMindInbox(state, self) {
  const rows = state.results.filter((r) => r.playerId === self.id);
  if (self.roleId !== "the-ashen-mind") return rows.map((r) => ({ text: r.text }));
  const masked = state.players.filter((p) => roleOf(p.roleId).masked && p.id !== self.id);
  return rows.filter((row) => {
    if (row.text.startsWith("Start-of-round snapshot")) return false;
    return !masked.some((player) => row.text.includes(player.name) && row.text.includes(roleOf(player.roleId).name));
  }).map((row) => ({ text: row.text }));
}

function ownActionNote(state, actor, action) {
  const when = action.phase === "lumination" ? "day" : "night";
  if (!actor) return `Your ${when} action is recorded.`;
  const names = (action.targets || []).map((id) => personName(state, id));
  if (action.skip && (action.voidedTargets || []).length) return `The GM set aside your ${when} action. It has no effect.`;
  if (action.skip) return `You skipped your ${when} action.`;
  return `Your ${when} action is recorded: ` + (action.label || "your ability") + (names.length ? " on " + names.join(" and ") : "") + ".";
}

function playerPublicLog(state) {
  const notices = [...(state.lastPublicRecord || []), ...(state.publicNotices || [])];
  const seen = new Set();
  return notices.filter((text) =>
    text.startsWith("Died tonight:") ||
    text.startsWith("Nobody died tonight.") ||
    text.startsWith("Nominations:") ||
    text.startsWith("Votes:") ||
    text.startsWith("A Sunmark") ||
    text.startsWith("The shot") ||
    / has died\.$/.test(text) ||
    / was executed\.$/.test(text)
  ).filter((text) => {
    if (seen.has(text)) return false;
    seen.add(text);
    return true;
  }).map((text, i) => ({ id: "pub" + i, text }));
}

function nightChoice(state, player, kind) {
  const act = phaseActions(state, player).find((item) => {
    if (kind === "inheritedKill") return item.label.includes("Inherited");
    if (kind === "kill") return /kill/i.test(item.label) && !item.label.includes("Inherited") && !item.label.includes("Red Scar");
    if (kind === "poison") return item.label.includes("Mirebane") || item.label.includes("poison");
    if (kind === "shield") return item.label.includes("shield");
    if (kind === "check") return /check|Warden|Eye|Failsafe|Silent Hand|Foresight/i.test(item.label);
    if (kind === "parallax") return item.label.includes("Parallax");
    if (kind === "swap") return item.label.includes("swap") || item.label.includes("Catalyst");
    return false;
  });
  if (!act) return "";
  if (act.skip) return "Skip";
  const names = (act.targets || []).map((id) => personName(state, id)).filter(Boolean);
  return names.join(" and ") || "your action";
}

function abilityUse(state, player) {
  if (!player?.roleId) return { text: "unlimited", ready: true };
  const role = roleOf(player.roleId);
  const copied = player.roleId === "the-echo-thief" && state.echoCopyRoleId ? roleOf(state.echoCopyRoleId) : null;
  const charged = Boolean(role.charged || copied?.charged);
  if (!charged) return { text: "unlimited", ready: true };
  if ((player.charges || 0) > 0) return { text: player.charges + " use left", ready: true, uses: player.charges };
  const until = deathsUntilRecharge(state, player);
  if (until == null) return { text: "unlimited", ready: true };
  if (until === 0) return { text: "ready again", ready: true, uses: 0 };
  return { text: "ready again after " + until + " more deaths", ready: false, uses: 0, deathsLeft: until };
}

function voteProgress(state) {
  if (state.phase !== "dawnAccord" || !state.ballotLocked || state.lastShotWindow) return null;
  const eligible = state.players.filter((player) => player.alive);
  const voted = eligible.filter((player) => Boolean((state.votes || {})[player.id]));
  return { voted: voted.length, eligible: eligible.length };
}

function needsLastShot(state) {
  const shooter = state.players.find((p) => p.roleId === "sunmark-shooter" || p.tempRoleId === "sunmark-shooter");
  return Boolean(state.hadExecution && shooter && canLastShot({ ...state, phase: "dawnAccord", hadExecution: true }, shooter));
}

function lastShotTaken(state) {
  return (state.actions || []).some((action) => action.round === state.round && action.phase === "dawnAccord" && String(action.label || "").includes("last shot"));
}

function summonChatOpen(state, player) {
  if (!player || !(state.summonedIds || []).length) return false;
  if (state.phase !== "lumination" && state.phase !== "dawnAccord") return false;
  const necro = player.alive && (player.roleId === "the-necroreclaimer" || player.tempRoleId === "the-necroreclaimer");
  return necro || (state.summonedIds || []).includes(player.id);
}

export function finishedRecord(engine, meta) {
  if (!engine?.winner) return null;
  return {
    id: meta.id,
    code: meta.code,
    endedAt: meta.endedAt,
    winner: engine.winner,
    players: (engine.players || []).map((player) => ({
      name: player.name,
      roleId: player.roleId,
      roleName: roleOf(player.roleId).name,
      alignment: player.team,
      alive: player.alive,
    })),
    deaths: (engine.obituary || []).map((row) => ({ name: row.name, when: row.when, how: row.how, round: row.round })),
    votes: (engine.chronicle || []).flatMap((segment) => (segment.lines || []).filter((line) => / voted /.test(line))),
    gmActions: (engine.gmPlainLog || []).map((entry) => entry.text),
  };
}

function nightProgress(state) {
  if (state.phase !== "ashFall") return null;
  let expected = 0;
  let received = 0;
  for (const player of state.players) {
    if (!player.alive) continue;
    const kinds = new Set(legalAshMoves(state, player).map((move) => (move.inherited ? "inheritedKill" : move.action)));
    if (player.syndShield) kinds.add("syndShield");
    for (const kind of kinds) {
      expected += 1;
      if (actionLocked(state, player, kind)) received += 1;
    }
  }
  return { received, expected };
}

function voteRows(state) {
  return Object.entries(state.votes || {}).filter(([, choice]) => choice && choice !== "SAVE").map(([id, choice]) => ({
    name: personName(state, id),
    choice: choice === NO_EXEC ? "No execution" : choice === "skip" ? "Skip" : personName(state, choice),
  }));
}

function seatWon(state, self) {
  if (!state.winner) return false;
  if (state.winner === "lumen") return self.team === "Lumen";
  if (state.winner === "ashen") return self.team === "Ashen";
  if (state.winner === "shadow") return self.roleId === "the-shadow-blade";
  if (state.winner === "syndic") return self.alive && self.syndicateMember && self.team !== "Ashen";
  return false;
}

export { DESIGN_DEFAULTS, ROLES };

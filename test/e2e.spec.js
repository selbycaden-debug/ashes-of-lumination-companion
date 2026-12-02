import { expect, test } from "@playwright/test";
import fs from "node:fs";

const NAMES = ["Ava", "Ben", "Cara", "Dee", "Eli"];

function rowByRole(page, text) {
  return page.getByTestId("player-row").filter({ has: page.locator(".rl", { hasText: text }) });
}

async function showRole(page) {
  const hold = page.getByTestId("hold-role");
  if (await hold.count()) await hold.dispatchEvent("pointerdown");
}

async function submitForms(page, ids) {
  for (const id of ids) {
    const form = page.getByTestId(id);
    if (!(await form.count())) continue;
    const selects = form.locator("select");
    const count = await selects.count();
    for (let i = 0; i < count; i++) {
      const value = await selects.nth(i).locator("option").nth(1).getAttribute("value");
      if (value) await selects.nth(i).selectOption(value);
    }
    const button = form.getByTestId("submit-action");
    if (await button.count()) await button.click();
    const posted = form.getByTestId("submit-statement");
    if (await posted.count()) await posted.click();
  }
}

test("five phones sit a full night, day, and vote", async ({ browser }) => {
  fs.mkdirSync("screenshots", { recursive: true });
  const gmContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const gm = await gmContext.newPage();
  await gm.goto("/");
  await gm.getByTestId("gm-name").fill("Caden");
  await gm.getByTestId("create-game").click();
  await expect(gm.getByTestId("room-code")).toHaveText(/^[A-Z0-9]{4}$/);
  const code = (await gm.getByTestId("room-code").innerText()).trim();

  const players = [];
  for (const name of NAMES) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto(`/?room=${code}`);
    await expect(page.getByTestId("join-code")).toHaveValue(code);
    if (name === "Ava") await page.screenshot({ path: "/opt/cursor/artifacts/lobby-join.png" });
    await page.getByTestId("join-name").fill(name);
    await page.getByTestId("join-submit").click();
    await expect(page.getByText("Waiting for the deal")).toBeVisible();
    players.push(page);
  }

  await expect(gm.getByTestId("seat-list")).toContainText("Eli");
  await gm.screenshot({ path: "/opt/cursor/artifacts/lobby.png" });
  await expect(gm.getByTestId("advanced-setup")).not.toHaveAttribute("open");
  await gm.getByTestId("open-rulebook").click();
  await expect(gm.getByTestId("rulebook-headline")).toHaveText("The main goal is always to kill the Ashen Tyrant.");
  await expect(gm.getByTestId("rulebook-band")).toContainText("Ashen: 1");
  await expect(gm.getByTestId("rulebook-band")).toContainText("Unaligned: 0");
  await expect(gm.getByTestId("rulebook-band")).toContainText("Lumen: 4");
  await gm.getByTestId("rulebook").getByRole("button", { name: "Close" }).click();
  await players[0].getByTestId("open-rulebook").click();
  await expect(players[0].getByTestId("rulebook")).toContainText("wins when every living player is the Syndic");
  await expect(players[0].getByTestId("rulebook")).toContainText("wins alone if last standing");
  await players[0].getByTestId("rulebook").getByRole("button", { name: "Close" }).click();
  await gm.getByTestId("setup-autofill").click();
  await expect(gm.getByRole("combobox").first()).not.toHaveValue("");
  await gm.getByTestId("deal").click();
  await expect(gm.getByTestId("gm-table")).toContainText("The Ashen Tyrant");
  await gm.getByTestId("open-rulebook").click();
  await expect(gm.getByTestId("rulebook-dealt")).toContainText("This deal:");
  await gm.getByTestId("rulebook").getByRole("button", { name: "Close" }).click();
  await showRole(players[0]);
  await expect(players[0].getByTestId("role-name")).toBeVisible();
  await gm.getByTestId("advance").click();
  await expect(gm.getByRole("heading", { name: /Ash Fall/ })).toBeVisible();
  await expect(gm.getByTestId("change-role")).toHaveCount(0);
  await expect(players[0].getByTestId("reveal")).toHaveCount(0);
  await expect(gm.getByTestId("ashfall-summary")).toContainText("Nothing here has been applied");
  await expect(gm.getByTestId("night-progress")).toContainText("of");
  await expect(gm.getByRole("button", { name: "Ahsoka" })).toHaveCount(0);
  await players[0].getByTestId("open-catalogue").click();
  await expect(players[0].getByTestId("catalogue")).toContainText("The Shadow Blade");
  await expect(players[0].getByTestId("catalogue")).toContainText("does not say which roles were dealt");
  await players[0].getByTestId("more-info-the-shadow-blade").click();
  await expect(players[0].getByTestId("role-detail-the-shadow-blade")).toContainText("succession");
  await players[0].getByTestId("more-info-voice-of-the-accord").click();
  await expect(players[0].getByTestId("thin-role").first()).toBeVisible();
  await players[0].getByRole("button", { name: "Role", exact: true }).click();

  await gm.screenshot({ path: "screenshots/gm-phone.png", fullPage: true });
  await players[0].screenshot({ path: "screenshots/player-phone.png", fullPage: true });

  let nightShot = false;
  for (const page of players) {
    await page.getByRole("button", { name: "Act", exact: true }).click();
    if (!nightShot && await page.getByTestId("action-art").count()) {
      await page.screenshot({ path: "/opt/cursor/artifacts/night-action.png" });
      nightShot = true;
    }
    const forms = page.locator("[data-testid^='form-']");
    const count = await forms.count();
    const ids = [];
    for (let i = 0; i < count; i++) ids.push(await forms.nth(i).getAttribute("data-testid"));
    await submitForms(page, ids);
  }
  expect(nightShot).toBe(true);
  await expect.poll(async () => {
    for (const page of players) {
      if (await page.getByText(/Locked in:|Action submitted/).count()) return true;
    }
    return false;
  }).toBeTruthy();
  await gm.getByRole("button", { name: /Copy to/ }).first().click();
  await gm.getByTestId("copy-draft").fill("Your night action is recorded.");
  await gm.getByTestId("copy-send").click();
  await expect.poll(async () => {
    for (const page of players) {
      await page.getByRole("button", { name: "Chat", exact: true }).click();
      if (await page.getByText("Your night action is recorded.").count()) return true;
    }
    return false;
  }).toBeTruthy();
  await gm.getByTestId("advance").click();
  await expect(gm.getByRole("heading", { name: /Lumination/ })).toBeVisible();
  await gm.getByRole("button", { name: "Log", exact: true }).click();
  await expect(gm.getByTestId("game-log")).toContainText("Earlier");
  await gm.getByRole("button", { name: "Table", exact: true }).click();

  await players[0].getByRole("button", { name: "Act", exact: true }).click();
  await expect(players[0].getByTestId("form-statement")).toHaveCount(0);
  await expect(players[0].getByTestId("form-nomination")).toHaveCount(0);
  await players[0].screenshot({ path: "/opt/cursor/artifacts/player-lumination.png" });
  await gm.getByTestId("advance").click();
  await expect(gm.getByRole("heading", { name: /Dawn Accord/ })).toBeVisible();

  let voteShot = false;
  for (const page of players) {
    await page.getByRole("button", { name: "Act", exact: true }).click();
    if (!(await page.getByTestId("form-nomination").count())) continue;
    if (!voteShot) {
      await page.screenshot({ path: "/opt/cursor/artifacts/vote.png" });
      voteShot = true;
    }
    await submitForms(page, ["form-nomination"]);
    await expect(page.getByText("Nomination submitted")).toBeVisible();
    await submitForms(page, ["form-vote"]);
  }
  await gm.getByRole("button", { name: "Vote", exact: true }).click();
  await expect(gm.getByTestId("voting-tab")).toContainText("Nominations");
  await gm.getByTestId("execution-choice").selectOption("NO_EXEC");
  await gm.getByTestId("advance").click();

  await players[0].getByRole("button", { name: "Chat", exact: true }).click();
  await expect(players[0].getByRole("button", { name: "Ashen" })).toHaveCount(0);
  await players[0].getByTestId("chat-input").fill("GM, it is Ava.");
  await players[0].getByTestId("chat-send").click();
  await gm.getByRole("button", { name: "Chat", exact: true }).click();
  await expect(gm.getByTestId("gm-chat-list")).toContainText("Ava");
  await expect(gm.getByTestId("chat-log")).toContainText("GM, it is Ava.");

  await gm.getByRole("button", { name: "Table", exact: true }).click();
  await expect(gm.getByTestId("gm-table")).toContainText("The Ashen Tyrant");
  await gm.screenshot({ path: "screenshots/gm-phone.png", fullPage: true });
  await players[0].getByRole("button", { name: "Role", exact: true }).click();
  await players[0].screenshot({ path: "screenshots/player-phone.png", fullPage: true });
});

test("GM kill and mire notes stay private, and the table does not end itself", async ({ browser }) => {
  const gmContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const gm = await gmContext.newPage();
  await gm.goto("/");
  await gm.getByTestId("gm-name").fill("Caden");
  await gm.getByTestId("create-game").click();
  const code = (await gm.getByTestId("room-code").innerText()).trim();
  const players = [];
  for (const name of NAMES) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto(`/?room=${code}`);
    await page.getByTestId("join-name").fill(name);
    await page.getByTestId("join-submit").click();
    await expect(page.getByText("Waiting for the deal")).toBeVisible();
    players.push(page);
  }
  await gm.getByTestId("deal").click();
  const tyrant = rowByRole(gm, "The Ashen Tyrant");
  await expect(tyrant).toBeVisible();
  const lumenRow = rowByRole(gm, "· Lumen").first();
  const editedName = (await lumenRow.locator("h3").innerText()).trim().split(/\s+/)[0];
  const editable = gm.getByTestId("player-row").filter({ has: gm.locator("h3", { hasText: editedName }) });
  const roleSelect = editable.getByTestId("change-role");
  await expect(roleSelect).toBeVisible();
  await expect(roleSelect.locator("option", { hasText: "· dealt" }).first()).toHaveText(/dealt/);
  const currentRole = await roleSelect.inputValue();
  const openRole = await roleSelect.locator("option").evaluateAll((options, current) => {
    const choice = options.find((option) => option.value !== current && !option.textContent.includes("dealt"));
    return choice ? choice.value : "";
  }, currentRole);
  await roleSelect.selectOption(openRole);
  const editedRole = (await roleSelect.locator("option:checked").innerText()).split(" · ")[0];
  await expect(players[NAMES.indexOf(editedName)].getByTestId("role-name")).toHaveText(editedRole);
  await editable.screenshot({ path: "/opt/cursor/artifacts/change-role.png" });
  await players[NAMES.indexOf(editedName)].screenshot({ path: "/opt/cursor/artifacts/role-changed.png" });
  await roleSelect.selectOption(currentRole);
  await gm.getByTestId("gm-table").screenshot({ path: "/opt/cursor/artifacts/gm-phone.png" });
  await gm.setViewportSize({ width: 1280, height: 800 });
  await gm.screenshot({ path: "/opt/cursor/artifacts/gm-laptop.png" });
  await gm.setViewportSize({ width: 390, height: 844 });
  const tyrantName = (await tyrant.locator("h3").innerText()).trim().split(/\s+/)[0];
  const seat = players[NAMES.indexOf(tyrantName)];
  await seat.screenshot({ path: "/opt/cursor/artifacts/ashen-role-card.png" });
  await gm.getByTestId("timer-5").click();
  await expect(seat.getByTestId("countdown")).toHaveText(/\d+:\d\d/);
  await seat.screenshot({ path: "/opt/cursor/artifacts/player-timer.png" });
  await expect(tyrant.getByTestId("set-ash")).toBeDisabled();
  await expect(tyrant.getByTestId("gm-mire")).toBeDisabled();
  await expect(tyrant.getByTestId("set-ash")).toHaveAttribute("title", "Ashen are immune");
  await expect(tyrant.getByTestId("gm-mire")).toHaveAttribute("title", "Ashen are immune");
  await tyrant.getByTestId("gm-kill").click();
  await expect(tyrant.locator("h3")).toContainText("dead");
  await expect(tyrant.getByTestId("remnant-portrait")).toHaveAttribute("src", /the-ashen-tyrant-remnant\.webp/);
  await expect(seat.getByTestId("remnant-portrait")).toHaveAttribute("src", /the-ashen-tyrant-remnant\.webp/);
  await expect(gm.getByTestId("win-suggestion")).toContainText("Lumen win condition met");
  await expect(gm.locator("h1")).toContainText("Roles dealt");
  await expect(seat.getByTestId("public-log")).toContainText(`Died tonight: ${tyrantName}.`);
  await expect(seat.getByText("win condition met")).toHaveCount(0);
  await gm.getByTestId("gm-table").screenshot({ path: "/opt/cursor/artifacts/gm-table-remnant.png" });
  await seat.screenshot({ path: "/opt/cursor/artifacts/dead-player-role-card.png" });
  await seat.screenshot({ path: "/opt/cursor/artifacts/remnant-card.png" });
  await tyrant.getByTestId("undo-kill").click();
  await expect(tyrant.locator("h3")).not.toContainText("dead");
  await expect(tyrant.getByTestId("portrait")).toHaveAttribute("src", /\/portraits\/the-ashen-tyrant\.webp/);
  await expect(seat.getByTestId("portrait")).toHaveAttribute("src", /\/portraits\/the-ashen-tyrant\.webp/);
  await expect(gm.getByTestId("win-suggestion")).toHaveCount(0);
  await expect(seat.getByTestId("public-log")).toHaveCount(0);

  const lumen = rowByRole(gm, "· Lumen").first();
  const lumenName = (await lumen.locator("h3").innerText()).trim().split(/\s+/)[0];
  const lumenPage = players[NAMES.indexOf(lumenName)];
  await lumen.getByTestId("gm-mire").click();
  await expect(lumen).toContainText("Mire note");
  await expect(lumenPage.getByText("Mire note")).toHaveCount(0);
  await lumen.getByTestId("undo-mire").click();
  await expect(lumen.getByText("Mire note")).toHaveCount(0);
  await lumenPage.screenshot({ path: "/opt/cursor/artifacts/lumen-role-card.png" });
  await lumenPage.getByTestId("open-catalogue").click();
  await expect(lumenPage.getByTestId("catalogue-Lumen").getByTestId("symbol-symbol-lumen-128")).toHaveAttribute("src", /symbol-lumen-128\.webp\?v=/);
  await expect(lumenPage.getByTestId("catalogue-Unaligned").getByTestId("symbol-symbol-unaligned-128")).toHaveAttribute("src", /symbol-unaligned-128\.webp\?v=/);
  await lumenPage.locator("section").filter({ has: lumenPage.getByTestId("catalogue-Lumen") }).screenshot({ path: "/opt/cursor/artifacts/all-roles-lumen.png" });
  await lumenPage.getByTestId("catalogue-Unaligned").scrollIntoViewIfNeeded();
  await lumenPage.getByTestId("catalogue-Unaligned").screenshot({ path: "/opt/cursor/artifacts/all-roles-unaligned.png" });
  await lumenPage.getByTestId("catalogue").screenshot({ path: "/opt/cursor/artifacts/all-roles-symbols.png" });

  await gm.getByTestId("end-game").click();
  await gm.getByTestId("end-side").selectOption("lumen");
  await gm.getByTestId("end-confirm").check();
  await gm.getByTestId("end-submit").click();
  await expect(gm.locator("h1")).toContainText("Ended");
  await expect(gm.getByTestId("recap")).toContainText("The Ashen Tyrant");
  await expect(seat.getByTestId("recap")).toContainText("The Ashen Tyrant");
  await expect(gm.getByTestId("recap-download")).toBeVisible();
  await seat.screenshot({ path: "/opt/cursor/artifacts/player-recap.png" });
});

test("GM roles, player Roles, Paradox form, and rejoin", async ({ browser, request }) => {
  let found = null;
  for (let attempt = 0; attempt < 30 && !found; attempt += 1) {
    const created = await (await request.post("/api/games", { data: { gmName: "Caden" } })).json();
    const tokens = {};
    for (const name of NAMES) {
      const joined = await (await request.post(`/api/games/${created.code}/join`, { data: { name } })).json();
      tokens[name] = joined.token;
    }
    const dealt = await (await request.post("/api/action", {
      headers: { authorization: `Bearer ${created.gmToken}` },
      data: { type: "deal" },
    })).json();
    const paradox = dealt.state.players.find((player) => player.roleId === "the-luminary-paradox");
    if (paradox) found = { code: created.code, gmToken: created.gmToken, tokens, name: paradox.name };
  }
  expect(found).toBeTruthy();

  async function openSeat(token, saved) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript(({ token: seatToken, saved: seat }) => {
      localStorage.setItem("aol-seat-token", seatToken);
      localStorage.setItem("aol-saved-seat", JSON.stringify(seat));
    }, { token, saved });
    const page = await context.newPage();
    await page.goto("/");
    return { context, page };
  }

  const gmSeat = await openSeat(found.gmToken, { token: found.gmToken, name: "Caden", code: found.code, kind: "gm" });
  const playerSeat = await openSeat(found.tokens[found.name], { token: found.tokens[found.name], name: found.name, code: found.code, kind: "player" });
  const gm = gmSeat.page;
  const player = playerSeat.page;
  await expect(gm.getByTestId("gm-table")).toContainText("The Luminary Paradox");
  await expect(player.getByTestId("role-name")).toHaveText("The Luminary Paradox");
  await expect(player.getByTestId("portrait")).toHaveAttribute("src", /\/portraits\/the-luminary-paradox\.webp/);

  await gm.getByTestId("gm-roles").click();
  await expect(gm.getByTestId("catalogue")).toContainText("does not say which roles were dealt");
  await expect(gm.getByTestId("catalogue")).toContainText("The Luminary Paradox");
  await gm.getByTestId("catalogue").screenshot({ path: "/opt/cursor/artifacts/gm-roles.png" });
  await player.getByTestId("open-catalogue").click();
  await expect(player.getByTestId("catalogue")).toContainText("does not say which roles were dealt");
  await expect(player.getByTestId("catalogue")).not.toContainText(found.name);
  await player.screenshot({ path: "/opt/cursor/artifacts/player-roles.png" });
  await player.getByRole("button", { name: "Role", exact: true }).click();
  await gm.getByRole("button", { name: "Table", exact: true }).click();

  const row = rowByRole(gm, "The Luminary Paradox");
  await expect(row.getByTestId("paradox-controls")).toBeVisible();
  await expect(row.getByTestId("seat-online")).toBeVisible();
  await row.screenshot({ path: "/opt/cursor/artifacts/paradox-controls.png" });

  await row.getByTestId("paradox-ashen").click();
  await expect(player.getByTestId("role-chip")).toHaveText("Ashen");
  await expect(player.getByTestId("win-text")).toContainText("Win with the Ashen");
  await expect(player.getByTestId("portrait")).toHaveAttribute("src", /the-luminary-paradox-ashen\.webp/);
  await expect(player.locator("main")).toHaveClass(/f-ashen/);
  await player.screenshot({ path: "/opt/cursor/artifacts/paradox-ashen-player.png" });
  await row.getByTestId("gm-kill").click();
  await expect(player.getByTestId("remnant-portrait")).toHaveAttribute("src", /the-luminary-paradox-ashen-remnant\.webp/);
  await player.screenshot({ path: "/opt/cursor/artifacts/paradox-ashen-remnant.png" });
  await row.getByTestId("undo-kill").click();
  await expect(player.getByTestId("portrait")).toHaveAttribute("src", /the-luminary-paradox-ashen\.webp/);
  await row.getByTestId("paradox-lumen").click();
  await expect(player.getByTestId("role-chip")).toHaveText("Lumen");
  await expect(player.getByTestId("win-text")).toContainText("Win with the Lumen");
  await expect(player.getByTestId("portrait")).toHaveAttribute("src", /the-luminary-paradox-lumen\.webp/);
  await expect(player.locator("main")).toHaveClass(/f-lumen/);
  await player.screenshot({ path: "/opt/cursor/artifacts/paradox-lumen-player.png" });

  await player.getByRole("button", { name: "Leave" }).click();
  await expect(player.getByTestId("rejoin")).toContainText(`Rejoin as ${found.name}`);
  await player.screenshot({ path: "/opt/cursor/artifacts/rejoin.png" });
  await player.getByTestId("rejoin").click();
  await expect(player.getByTestId("role-name")).toHaveText("The Luminary Paradox");
  await expect(player.getByTestId("role-chip")).toHaveText("Lumen");
  await gm.getByRole("button", { name: "Leave" }).click();
  await expect(gm.getByTestId("rejoin")).toContainText("Rejoin as Caden");
  await gm.screenshot({ path: "/opt/cursor/artifacts/gm-rejoin.png" });
  await gm.getByTestId("rejoin").click();
  await expect(gm.getByTestId("gm-table")).toContainText("The Luminary Paradox");
});

test("an Unaligned role card uses the violet glass frame", async ({ browser, request }) => {
  const names = ["Ava", "Ben", "Cara", "Dee", "Eli", "Fay", "Gus", "Hana", "Ivo", "Jun"];
  const created = await (await request.post("/api/games", { data: { gmName: "Caden" } })).json();
  const tokens = {};
  for (const name of names) {
    const joined = await (await request.post(`/api/games/${created.code}/join`, { data: { name } })).json();
    tokens[name] = joined.token;
  }
  const dealt = await (await request.post("/api/action", {
    headers: { authorization: `Bearer ${created.gmToken}` },
    data: { type: "deal" },
  })).json();
  const unaligned = dealt.state.players.find((player) => player.alignment === "Unaligned");
  expect(unaligned).toBeTruthy();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript((token) => localStorage.setItem("aol-seat-token", token), tokens[unaligned.name]);
  const page = await context.newPage();
  await page.goto("/");
  await showRole(page);
  await expect(page.getByTestId("role-chip")).toHaveText("Unaligned");
  await expect(page.getByTestId("role-frame").locator(".arch")).toHaveClass(/f-unaligned/);
  await page.screenshot({ path: "/opt/cursor/artifacts/role-card-unaligned.png" });
});

test("QR join, phone themes, night lock, vote progress, and GM history", async ({ browser }) => {
  const gmContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const gm = await gmContext.newPage();
  await gm.goto("/");
  await gm.getByTestId("gm-name").fill("Caden");
  await gm.getByTestId("create-game").click();
  await expect(gm.getByTestId("join-qr")).toHaveAttribute("src", /^data:image\/png/);
  await gm.screenshot({ path: "/opt/cursor/artifacts/gm-lobby-qr.png" });
  const code = (await gm.getByTestId("room-code").innerText()).trim();

  const players = [];
  for (const name of NAMES) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto(`/?room=${code}`);
    await page.getByTestId("join-name").fill(name);
    await page.getByTestId("join-submit").click();
    players.push(page);
  }
  await gm.getByTestId("deal").click();
  await expect(players[0].getByTestId("phone-rule")).toContainText("Never show your phone");
  await players[0].screenshot({ path: "/opt/cursor/artifacts/player-phone-dark.png" });
  await showRole(players[0]);
  await players[0].screenshot({ path: "/opt/cursor/artifacts/player-phone-dark-role.png" });
  await players[0].getByTestId("theme-toggle").click();
  await expect(players[0].locator("main")).toHaveClass(/theme-light/);
  await players[0].screenshot({ path: "/opt/cursor/artifacts/player-phone-light.png" });

  await gm.getByTestId("advance").click();
  let actor = players[0];
  for (const page of players) {
    await page.getByRole("button", { name: "Act", exact: true }).click();
    if (await page.locator("[data-testid^='form-']").count()) {
      actor = page;
      break;
    }
  }
  const forms = actor.locator("[data-testid^='form-']");
  const ids = [];
  for (let i = 0; i < await forms.count(); i++) ids.push(await forms.nth(i).getAttribute("data-testid"));
  await submitForms(actor, ids.filter((id) => id !== "form-statement"));
  await expect(actor.getByTestId("locked-in").first()).toBeVisible();
  await actor.screenshot({ path: "/opt/cursor/artifacts/night-locked.png" });

  await gm.getByTestId("advance").click();
  await gm.getByTestId("advance").click();
  await players[1].getByRole("button", { name: "Act", exact: true }).click();
  await submitForms(players[1], ["form-vote"]);
  await expect(gm.getByTestId("vote-progress")).toContainText("1 of");
  await expect(players[0].getByTestId("vote-waiting")).toContainText("Waiting on others");
  await expect(players[0].getByTestId("vote-waiting")).not.toContainText("voted for");
  await gm.screenshot({ path: "/opt/cursor/artifacts/vote-progress.png" });

  await gm.getByTestId("end-game").click();
  await gm.getByTestId("end-side").selectOption("lumen");
  await gm.getByTestId("end-confirm").check();
  await gm.getByTestId("end-submit").click();
  await expect(gm.getByTestId("game-history")).toContainText("lumen");
  await gm.screenshot({ path: "/opt/cursor/artifacts/gm-history.png" });
});

test("the GM checklist is a reminder during Ash Fall and Lumination", async ({ browser, request }) => {
  const dayRoles = new Set(["the-self-known", "sunmark-shooter", "the-necroreclaimer", "the-red-scar", "the-syndic"]);
  let found = null;
  for (let attempt = 0; attempt < 20 && !found; attempt += 1) {
    const created = await (await request.post("/api/games", { data: { gmName: "Caden" } })).json();
    const tokens = {};
    for (const name of NAMES) {
      const joined = await (await request.post(`/api/games/${created.code}/join`, { data: { name } })).json();
      tokens[name] = joined.token;
    }
    await request.post("/api/action", { headers: { authorization: `Bearer ${created.gmToken}` }, data: { type: "deal" } });
    const started = await (await request.post("/api/action", { headers: { authorization: `Bearer ${created.gmToken}` }, data: { type: "resolve" } })).json();
    const rows = started.state.checklist?.rows || [];
    const hasDay = started.state.players.some((player) => dayRoles.has(player.roleId));
    if (rows.length >= 2 && hasDay) found = { code: created.code, gmToken: created.gmToken, tokens };
  }
  expect(found).toBeTruthy();
  const gmContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await gmContext.addInitScript((token) => localStorage.setItem("aol-seat-token", token), found.gmToken);
  const gm = await gmContext.newPage();
  await gm.goto("/");
  await expect(gm.getByTestId("gm-checklist")).toBeVisible();
  const playerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const player = await playerContext.newPage();
  const actorName = (await gm.getByTestId("check-item").filter({ hasText: "waiting" }).first().innerText()).split("·")[0].trim();
  await player.goto("/");
  await player.evaluate((token) => localStorage.setItem("aol-seat-token", token), found.tokens[actorName]);
  await player.reload();
  await player.getByRole("button", { name: "Act", exact: true }).click();
  const forms = player.locator("[data-testid^='form-']");
  const ids = [];
  for (let i = 0; i < await forms.count(); i++) ids.push(await forms.nth(i).getAttribute("data-testid"));
  await submitForms(player, ids.filter((id) => id !== "form-statement"));
  await expect(gm.getByTestId("gm-checklist")).toContainText("waiting");
  await expect(gm.getByTestId("check-item").filter({ hasNotText: "waiting" }).first()).toBeVisible();
  await expect(player.getByTestId("gm-checklist")).toHaveCount(0);
  const box = gm.getByTestId("check-box").first();
  await box.check();
  await expect(gm.getByTestId("handled-count")).toContainText("1 of");
  await gm.reload();
  await expect(gm.getByTestId("check-box").first()).toBeChecked();
  await gm.getByTestId("check-item").filter({ hasText: "waiting" }).first().evaluate((el) => el.scrollIntoView({ block: "center" }));
  await gm.screenshot({ path: "/opt/cursor/artifacts/checklist-ash-fall.png" });
  await gm.getByTestId("advance").click();
  await expect(gm.getByTestId("handled-count")).toContainText("0 of");
  await gm.getByTestId("gm-checklist").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await gm.screenshot({ path: "/opt/cursor/artifacts/checklist-lumination.png" });
});

test("the GM can broadcast a story beat onto the players' phones", async ({ browser, request }) => {
  const gmContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const gm = await gmContext.newPage();
  await gm.goto("/");
  await gm.getByTestId("gm-name").fill("Caden");
  await gm.getByTestId("create-game").click();
  const code = (await gm.getByTestId("room-code").innerText()).trim();
  const playerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const player = await playerContext.newPage();
  await player.goto(`/?room=${code}`);
  await player.getByTestId("join-name").fill("Ava");
  await player.getByTestId("join-submit").click();
  for (const name of ["Ben", "Cara", "Dee", "Eli"]) {
    expect((await request.post(`/api/games/${code}/join`, { data: { name } })).ok()).toBeTruthy();
  }
  await expect(gm.getByTestId("seat-list").locator("li")).toHaveCount(5);
  await gm.getByTestId("deal").click();
  await gm.getByTestId("gm-story").click();
  await expect(gm.getByTestId("story-beat-prologue")).toBeVisible();
  await gm.evaluate(() => document.fonts.ready);
  const selected = await gm.getByTestId("story-beat-prologue").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(selected).toBe("rgb(201, 168, 90)");
  const panelTitle = await gm.locator(".story-panel-title").evaluate((el) => getComputedStyle(el).fontFamily);
  expect(panelTitle).toMatch(/Cinzel/);
  await gm.getByTestId("story-panel").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await gm.screenshot({ path: "/opt/cursor/artifacts/story-gm-panel.png" });

  async function pushBeat(id) {
    const beat = gm.getByTestId(`story-beat-${id}`);
    await beat.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await beat.click();
    const button = gm.getByTestId("story-push");
    await button.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await button.click();
  }

  await pushBeat("prologue");
  await expect(player.getByTestId("story-lock")).toBeVisible();
  await expect(player.getByTestId("story-lock").locator("button")).toHaveCount(0);
  await expect(player.getByTestId("story-title")).toHaveText(/Beginning/i);
  await expect(player.getByTestId("story-logo")).toHaveAttribute("src", /logo-640\.webp/);
  await player.evaluate(async () => {
    await document.fonts.load('600 32px Cinzel');
    await document.fonts.load('400 20px "Cormorant Garamond"');
    await document.fonts.load('400 12px "Marcellus SC"');
  });
  const titleFont = await player.getByTestId("story-title").evaluate((el) => getComputedStyle(el).fontFamily);
  const bodyFont = await player.locator(".story-body p").first().evaluate((el) => getComputedStyle(el).fontFamily);
  const labelFont = await player.locator(".story-kicker").first().evaluate((el) => getComputedStyle(el).fontFamily);
  expect(titleFont).toMatch(/Cinzel/);
  expect(bodyFont).toMatch(/Cormorant Garamond/);
  expect(labelFont).toMatch(/Marcellus SC/);
  expect(await player.evaluate(() => document.fonts.check('600 32px Cinzel'))).toBe(true);
  await player.screenshot({ path: "/opt/cursor/artifacts/story-prologue.png" });
  await player.locator(".story-sheet").evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const ending = player.getByText(/too late/);
  await expect(ending).toBeVisible();
  const endBox = await ending.boundingBox();
  const holdBox = await player.getByTestId("story-hold").boundingBox();
  expect(endBox.y + endBox.height).toBeLessThanOrEqual(holdBox.y + 1);
  await player.screenshot({ path: "/opt/cursor/artifacts/story-prologue-bottom.png" });

  await pushBeat("night-1");
  await gm.locator(".story-pronoun", { hasText: "Ava" }).locator("select").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await gm.locator(".story-pronoun", { hasText: "Ava" }).locator("select").selectOption("she");
  const fallen = gm.getByTestId("story-fallen");
  await fallen.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const label = (await fallen.locator("option").allInnerTexts()).find((item) => item.startsWith("Ava"));
  await fallen.selectOption({ label });
  await gm.getByTestId("story-push").click();
  await expect(player.getByTestId("story-fallen-name")).toHaveText("Ava");
  await expect(player.getByTestId("story-remnant")).toBeVisible();
  await expect(player.getByTestId("story-lock")).toContainText("She stirred");
  await expect(player.getByTestId("story-lock")).toContainText("lay in bed, the air thick with the scent of rain");
  await expect(player.getByTestId("story-lock")).not.toContainText("MISSING WORDS");
  await player.screenshot({ path: "/opt/cursor/artifacts/story-night-1.png" });
  await player.screenshot({ path: "/opt/cursor/artifacts/story-phone.png" });

  for (const [id, file, title] of [
    ["ending-lumen", "story-ending-lumen.png", "Lumen Victory"],
    ["ending-ashen", "story-ending-ashen.png", "Ashen Victory"],
    ["ending-syndic", "story-ending-syndic.png", "Syndic Victory"],
  ]) {
    await pushBeat(id);
    await expect(player.getByTestId("story-title")).toHaveText(new RegExp(title, "i"));
    await player.screenshot({ path: `/opt/cursor/artifacts/${file}` });
  }

  await gm.getByTestId("story-release").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await gm.getByTestId("story-release").click();
  await expect(player.getByTestId("story-lock")).toHaveCount(0);
  await player.getByTestId("theme-toggle").click();
  await expect(player.locator("main")).toHaveClass(/theme-light/);
  await pushBeat("prologue");
  await expect(player.getByTestId("story-lock")).toBeVisible();
  await expect(player.locator("main")).toHaveClass(/theme-light/);
  await player.screenshot({ path: "/opt/cursor/artifacts/story-prologue-light.png" });
});

test("the how to play briefing stands alone", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("how-to-play")).toBeVisible();
  await page.goto("/how-to-play");
  await expect(page.getByTestId("briefing-title")).toHaveText("Goal and how you win");
  await expect(page.getByTestId("briefing-indicator")).toHaveText("1 of 8");
  await expect(page.getByTestId("briefing-step")).not.toContainText("Whispering Harbinger");
  await page.screenshot({ path: "/opt/cursor/artifacts/briefing-first.png" });
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("briefing-title")).toHaveText("How a round flows");
  await page.getByRole("button", { name: "Ash Touched" }).click();
  await expect(page.getByTestId("glossary-note")).toContainText("may be true or false");
  await page.getByTestId("briefing-next").click();
  await expect(page.getByTestId("briefing-title")).toHaveText("Ash Fall");
  await expect(page.getByTestId("briefing-step")).toContainText("Many roles act at Ash Fall");
  await expect(page.getByTestId("briefing-step")).not.toContainText("Players who have no action may be omitted");
  const last = page.locator(".briefing-points li").last();
  const lastBox = await last.boundingBox();
  const navBox = await page.locator(".briefing-nav").boundingBox();
  expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(navBox.y + 1);
  await page.screenshot({ path: "/opt/cursor/artifacts/briefing-ash-fall.png" });
  await page.getByTestId("briefing-next").click();
  await expect(page.getByTestId("briefing-title")).toHaveText("Lumination");
  await expect(page.getByTestId("briefing-step")).toContainText("talk to one another in person");
  await expect(page.getByTestId("briefing-step")).toContainText("privately or in groups");
  await expect(page.locator(".briefing-points li")).toHaveCount(3);
  await expect(page.getByTestId("briefing-step")).toContainText("secretly use a day ability");
  await expect.poll(() => page.locator(".briefing-art img").first().evaluate((img) => img.naturalWidth)).toBeGreaterThan(20);
  await page.screenshot({ path: "/opt/cursor/artifacts/briefing-lumination.png" });
  await page.getByTestId("briefing-next").click();
  await expect(page.getByTestId("briefing-title")).toHaveText("The Dawn Accord");
  await page.locator(".briefing-scroll").evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const dawnLast = page.locator(".briefing-points li").last();
  const dawnBox = await dawnLast.boundingBox();
  const dawnNav = await page.locator(".briefing-nav").boundingBox();
  expect(dawnBox.y + dawnBox.height).toBeLessThanOrEqual(dawnNav.y + 1);
  await page.screenshot({ path: "/opt/cursor/artifacts/briefing-dawn.png" });
  await page.getByTestId("briefing-roles").click();
  await expect(page.getByTestId("role-card")).toHaveCount(26);
  await page.screenshot({ path: "/opt/cursor/artifacts/briefing-roles.png" });
  await page.getByTestId("role-card").first().click();
  await expect(page.getByTestId("role-detail")).toBeVisible();
  await page.getByTestId("role-next").click();
  await page.screenshot({ path: "/opt/cursor/artifacts/briefing-role.png" });
  await page.getByTestId("briefing-back-steps").click();
  await page.getByTestId("briefing-glossary-open").click();
  await expect(page.getByTestId("briefing-glossary")).toBeVisible();
  await expect(page.getByTestId("glossary-ash-touched")).toContainText("doesn't know it");
  await expect(page.getByTestId("glossary-mire-touched")).toContainText("false information");
  await expect(page.getByTestId("glossary-mire-touched")).toContainText("next Dawn Accord");
  await page.getByTestId("glossary-conditions").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await expect(page.getByTestId("glossary-ash-touched")).toBeInViewport();
  await expect(page.getByTestId("glossary-mire-touched")).toBeInViewport();
  await page.screenshot({ path: "/opt/cursor/artifacts/briefing-glossary.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/how-to-play");
  await expect(page.getByTestId("briefing-title")).toBeVisible();
  await page.screenshot({ path: "/opt/cursor/artifacts/briefing-phone.png" });
});

test("a player can open the phase guide without leaving the table", async ({ browser }) => {
  const gmContext = await browser.newContext();
  const gm = await gmContext.newPage();
  await gm.goto("/");
  await gm.getByTestId("gm-name").fill("Caden");
  await gm.getByTestId("create-game").click();
  const code = (await gm.getByTestId("room-code").innerText()).trim();
  const playerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const player = await playerContext.newPage();
  await player.goto(`/?room=${code}`);
  await player.getByTestId("join-name").fill("Ava");
  await player.getByTestId("join-submit").click();
  await expect(player.getByTestId("open-rulebook")).toBeVisible();
  await player.screenshot({ path: "/opt/cursor/artifacts/player-rulebook-entry.png" });
  await player.getByTestId("open-rulebook").click();
  await expect(player.getByTestId("rulebook-phases")).toBeVisible();
  await expect(player.getByTestId("phase-lumination")).toContainText("talk to one another in person");
  await expect(player.getByTestId("phase-lumination")).toContainText("privately or in groups");
  await expect(player.getByTestId("phase-lumination")).toContainText("secretly use a day ability");
  await expect(player.getByTestId("phase-lumination")).not.toContainText("statement");
  await expect(player.getByTestId("phase-lumination")).not.toContainText("nominat");
  await expect(player.getByTestId("phase-dawn")).toContainText("Nominations happen only in the Dawn Accord");
  await player.getByTestId("rulebook-phases").screenshot({ path: "/opt/cursor/artifacts/player-phases.png" });
  await player.getByTestId("phase-ash-fall").screenshot({ path: "/opt/cursor/artifacts/player-phase-ash-fall.png" });
  await player.getByTestId("phase-lumination").screenshot({ path: "/opt/cursor/artifacts/player-phase-lumination.png" });
  await player.getByTestId("phase-dawn").screenshot({ path: "/opt/cursor/artifacts/player-phase-dawn.png" });
  await expect(player.getByTestId("rulebook-glossary")).toBeVisible();
  await expect(player.getByTestId("glossary-ash-touched")).toContainText("doesn't know it");
  await expect(player.getByTestId("glossary-ash-touched")).toContainText("may be true or false");
  await expect(player.getByTestId("glossary-ash-touched")).toContainText("not a team");
  await expect(player.getByTestId("glossary-mire-touched")).toContainText("false information");
  await expect(player.getByTestId("glossary-mire-touched")).toContainText("end of the next Dawn Accord");
  await expect(player.getByTestId("glossary-mire-touched")).toContainText("3 times");
  await expect(player.getByTestId("glossary-mire-touched")).toContainText("shield stops the death but not the poison");
  await player.getByTestId("glossary-ash-touched").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await expect(player.getByTestId("glossary-ash-touched")).toBeInViewport();
  await expect(player.getByTestId("glossary-mire-touched")).toBeInViewport();
  await player.screenshot({ path: "/opt/cursor/artifacts/player-glossary.png" });
  await player.getByRole("button", { name: "Close" }).click();
  await expect(player.getByTestId("rulebook")).toHaveCount(0);
  await expect(player.getByTestId("open-rulebook")).toBeVisible();
});

test("day actions wait on the GM, then resolve in one step", async ({ browser, request }) => {
  const created = await (await request.post("/api/games", { data: { gmName: "Caden" } })).json();
  const tokens = {};
  for (const name of NAMES) {
    const joined = await (await request.post(`/api/games/${created.code}/join`, { data: { name } })).json();
    tokens[name] = joined.token;
  }
  const gmCall = (data) => request.post("/api/action", { headers: { authorization: `Bearer ${created.gmToken}` }, data });
  await gmCall({ type: "deal" });
  const wanted = {
    Ava: "sunmark-shooter",
    Ben: "the-ashen-tyrant",
    Cara: "the-self-known",
    Dee: "voice-of-the-accord",
    Eli: "the-lumen-guard",
  };
  for (let i = 0; i < 8; i += 1) {
    const view = await (await request.get("/api/state", { headers: { authorization: `Bearer ${created.gmToken}` } })).json();
    const mismatch = view.players.find((person) => wanted[person.name] && person.roleId !== wanted[person.name]);
    if (!mismatch) break;
    expect((await gmCall({ type: "change-role", playerId: mismatch.id, roleId: wanted[mismatch.name] })).ok()).toBeTruthy();
  }
  const seated = await (await request.get("/api/state", { headers: { authorization: `Bearer ${created.gmToken}` } })).json();
  expect(seated.players.find((person) => person.name === "Ava").roleId).toBe("sunmark-shooter");
  expect((await gmCall({ type: "resolve" })).ok()).toBeTruthy();
  expect((await gmCall({ type: "resolve" })).ok()).toBeTruthy();
  const ben = seated.players.find((person) => person.name === "Ben");
  const shot = await request.post("/api/action", {
    headers: { authorization: `Bearer ${tokens.Ava}` },
    data: { type: "submit", ability: "shot", targetId: ben.id },
  });
  expect(shot.ok()).toBeTruthy();

  const gmContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await gmContext.addInitScript((token) => localStorage.setItem("aol-seat-token", token), created.gmToken);
  const gm = await gmContext.newPage();
  await gm.goto("/");
  await expect(gm.getByTestId("day-progress")).toContainText("1 of 2");
  await expect(gm.getByTestId("day-unresolved")).toContainText("still out");
  await expect(gm.getByTestId("advance")).toContainText("Resolve day actions");
  await expect(gm.getByTestId("ashfall-summary")).toContainText("Ava");
  await expect(gm.getByTestId("ashfall-summary")).toContainText("Ben");
  await expect(gm.getByTestId("player-row").filter({ hasText: "Ben" })).not.toContainText("dead");
  await gm.getByTestId("ashfall-summary").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await gm.screenshot({ path: "/opt/cursor/artifacts/day-actions-waiting.png" });

  await gm.getByTestId("advance").click();
  await expect(gm.getByRole("heading", { name: /Dawn Accord/ })).toBeVisible();
  await expect(gm.getByTestId("public-log")).toContainText("A Sunmark shot was declared at Ben");
  await expect(gm.getByTestId("public-log")).toContainText("Ben has died");
  await gm.getByTestId("public-log").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await gm.screenshot({ path: "/opt/cursor/artifacts/day-actions-resolved.png" });

  const avaContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await avaContext.addInitScript((token) => localStorage.setItem("aol-seat-token", token), tokens.Ava);
  const ava = await avaContext.newPage();
  await ava.goto("/");
  await ava.getByRole("button", { name: "Role", exact: true }).click();
  await expect(ava.getByTestId("public-log")).toContainText("Ben has died");
  await expect(ava.getByText("Your shot hit Ben.")).toBeVisible();
  await ava.getByText("Your shot hit Ben.").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await ava.screenshot({ path: "/opt/cursor/artifacts/player-day-result.png" });

  await ava.goto("/how-to-play");
  await ava.getByTestId("briefing-next").click();
  await ava.getByTestId("briefing-next").click();
  await ava.getByTestId("briefing-next").click();
  await expect(ava.getByTestId("briefing-title")).toHaveText("Lumination");
  await expect(ava.getByTestId("briefing-step")).toContainText("secretly use a day ability");
  await ava.screenshot({ path: "/opt/cursor/artifacts/lumination-copy.png" });
});

test("the Red Scar kill resolves before a Sunmark shot on the same player", async ({ browser, request }) => {
  const created = await (await request.post("/api/games", { data: { gmName: "Caden" } })).json();
  const tokens = {};
  for (const name of NAMES) {
    const joined = await (await request.post(`/api/games/${created.code}/join`, { data: { name } })).json();
    tokens[name] = joined.token;
  }
  const gmCall = (data) => request.post("/api/action", { headers: { authorization: `Bearer ${created.gmToken}` }, data });
  const gmState = () => request.get("/api/state", { headers: { authorization: `Bearer ${created.gmToken}` } });
  await gmCall({ type: "deal" });
  const wanted = {
    Ava: "sunmark-shooter",
    Ben: "the-red-scar",
    Cara: "the-ashen-mirebane",
    Dee: "the-ashen-tyrant",
    Eli: "voice-of-the-accord",
  };
  for (let i = 0; i < 8; i += 1) {
    const view = await (await gmState()).json();
    const mismatch = view.players.find((person) => wanted[person.name] && person.roleId !== wanted[person.name]);
    if (!mismatch) break;
    expect((await gmCall({ type: "change-role", playerId: mismatch.id, roleId: wanted[mismatch.name] })).ok()).toBeTruthy();
  }
  const seated = await (await gmState()).json();
  expect(seated.players.find((person) => person.name === "Ben").roleId).toBe("the-red-scar");
  const cara = seated.players.find((person) => person.name === "Cara");
  expect((await gmCall({ type: "resolve" })).ok()).toBeTruthy();
  expect((await gmCall({ type: "resolve" })).ok()).toBeTruthy();
  expect((await request.post("/api/action", {
    headers: { authorization: `Bearer ${tokens.Ava}` },
    data: { type: "submit", ability: "shot", targetId: cara.id },
  })).ok()).toBeTruthy();
  expect((await request.post("/api/action", {
    headers: { authorization: `Bearer ${tokens.Ben}` },
    data: { type: "submit", ability: "dayKill", targetId: cara.id },
  })).ok()).toBeTruthy();

  const gmContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await gmContext.addInitScript((token) => localStorage.setItem("aol-seat-token", token), created.gmToken);
  const gm = await gmContext.newPage();
  await gm.goto("/");
  await expect(gm.getByTestId("ashfall-summary")).toContainText("declaring a shot at Cara");
  await expect(gm.getByTestId("ashfall-summary")).toContainText("secret day kill");
  await expect(gm.getByTestId("player-row").filter({ hasText: "Cara" })).not.toContainText("dead");
  await gm.getByTestId("advance").click();
  await expect(gm.getByRole("heading", { name: /Dawn Accord/ })).toBeVisible();
  await expect(gm.getByTestId("public-log")).toContainText("The shot did not kill");
  await expect(gm.getByTestId("public-log")).toContainText("Cara has died");

  const after = await (await gmState()).json();
  const texts = after.log.map((line) => line.text);
  const killAt = texts.findIndex((text) => text.includes("Cara has died (a secret day kill)"));
  const shotAt = texts.findIndex((text) => text.includes("A Sunmark shot was declared at Cara"));
  expect(killAt).toBeGreaterThanOrEqual(0);
  expect(shotAt).toBeGreaterThanOrEqual(0);
  expect(shotAt).toBeLessThan(killAt);
  expect(texts.some((text) => text.includes("has died (a Sunmark shot)"))).toBe(false);
});

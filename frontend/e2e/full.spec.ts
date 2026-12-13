import { test, expect, type Page } from "@playwright/test";

// Creates real wallets and real notes on Aztec testnet. Run explicitly:
//   ONWALLZ_FULL_E2E=1 npm run test:e2e:full
test.skip(!process.env.ONWALLZ_FULL_E2E, "set ONWALLZ_FULL_E2E=1 to run the real chain flow");

test.setTimeout(900_000);

async function createWallet(page: Page) {
  await page.goto("/?theme=light");
  await page.getByRole("button", { name: "in-app wallet" }).click();
  await page.getByRole("button", { name: /create a new wallet/i }).click();

  const backup = page.locator(".verify-card textarea[readonly]").first();
  await expect(page.getByText("your backup, keep it")).toBeVisible({ timeout: 120_000 });
  await expect(backup).toBeVisible({ timeout: 120_000 });
  await page.getByRole("button", { name: "I saved it" }).click();
  await expect(page.getByRole("dialog")).toBeHidden({ timeout: 30_000 });
}

async function createWall(page: Page, handle: string) {
  await createWallet(page);
  await page.getByPlaceholder("yourname.fog").fill(handle);
  await page.getByRole("button", { name: new RegExp(`^create @${handle}$`, "i") }).click();
  await expect(page).toHaveURL(new RegExp(`#/w/${handle}$`), { timeout: 180_000 });
  await expect(page.getByRole("heading", { name: handle })).toBeVisible({ timeout: 30_000 });
}

test("owner creates a wall, visitor writes, owner replies", async ({ browser }) => {
  const stamp = Date.now().toString(36).slice(-7);
  const ownerHandle = `ow${stamp}`;
  const visitorHandle = `vw${stamp}`;
  const note = `gm from playwright ${stamp}`;
  const reply = `received ${stamp}`;

  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  owner.setDefaultTimeout(120_000);
  await createWall(owner, ownerHandle);

  const visitorContext = await browser.newContext();
  const visitor = await visitorContext.newPage();
  visitor.setDefaultTimeout(120_000);
  await createWall(visitor, visitorHandle);

  await visitor.goto(`/?theme=light#/w/${ownerHandle}`);
  const composer = visitor.getByPlaceholder("say the thing.");
  await expect(composer).toBeVisible({ timeout: 120_000 });
  await composer.fill(note);
  await visitor.getByRole("button", { name: "leave it" }).click();
  await expect(visitor.getByText(note)).toBeVisible({ timeout: 600_000 });

  // Navigate inside the SPA. A full reload drops the in-app wallet, which is a
  // separate persistence issue; this flow tests the connected owner.
  await owner.evaluate(() => {
    window.location.hash = "#/";
  });
  await owner.waitForTimeout(700);
  await owner.evaluate((handle) => {
    window.location.hash = `#/w/${handle}`;
  }, ownerHandle);
  await expect(owner.getByText(note)).toBeVisible({ timeout: 600_000 });
  await owner.getByRole("button", { name: /reply/i }).first().click();
  await owner.getByPlaceholder("answer them.").fill(reply);
  await owner.getByRole("button", { name: "reply", exact: true }).click();
  await expect(owner.getByText(reply)).toBeVisible({ timeout: 600_000 });

  await ownerContext.close();
  await visitorContext.close();
});

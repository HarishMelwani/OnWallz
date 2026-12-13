import { test, expect } from "@playwright/test";

test.use({ viewport: { width: 1366, height: 768 } });

test("home fits and the wallet dialog is usable", async ({ page }) => {
  await page.goto("/?theme=light");

  await expect(page.getByText("testnet, data may reset")).toBeVisible();

  const fits = await page.evaluate(
    () => document.body.scrollHeight <= window.innerHeight + 1,
  );
  expect(fits).toBe(true);

  await page.getByRole("button", { name: "in-app wallet" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("not for mainnet")).toBeVisible();

  const focusInside = await page.evaluate(() => {
    const d = document.querySelector('[role="dialog"]');
    return !!d && d.contains(document.activeElement);
  });
  expect(focusInside).toBe(true);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

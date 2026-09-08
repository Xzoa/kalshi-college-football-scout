import { test, expect } from "@playwright/test";
test("practice setup, navigation, limits, pause, and live lock work", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Your first-half game plan." }),
  ).toBeVisible();
  await expect(page.getByText("PRACTICE MODE", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Start scouting", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Pause new buys", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Pause new buys", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Start scouting", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Review & enable live" }),
  ).toBeDisabled();
  await page.getByLabel("Maximum per game ($)").fill("4");
  await page.getByRole("button", { name: "Save limits" }).click();
  await expect(page.getByText("Trading limits saved.")).toBeVisible();
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await expect(page.getByText("$4.00 maximum per game")).toBeVisible();
  await page.getByRole("button", { name: "Games", exact: true }).click();
  await page.getByLabel("Search games").fill("Test");
  await expect(page.getByText("Waiting for the next matchup")).toBeVisible();
  await page.getByRole("button", { name: "Positions", exact: true }).click();
  await expect(page.getByText("No open positions")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Close positions", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByText("Limits updated")).toBeVisible();
});
test("isolated example explains losses and cannot place an order", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "See an example" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByText("ILLUSTRATIVE EXAMPLE · NO ORDER IS PLACED"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Got it" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
test("small screen remains usable without page overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Your first-half game plan." }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByLabel("Maximum per game ($)")).toBeVisible();
});
test("local API blocks cross-origin and unconfirmed live requests", async ({
  request,
}) => {
  const state = await request.get("/api/state");
  const data = await state.json();
  expect(data.mode).toBe("practice");
  expect(
    (
      await request.post("/api/control", { data: { action: "resume" } })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.get("/api/state", {
        headers: { Origin: "https://example.com" },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.post("/api/mode", {
        headers: { "X-Scout-Token": data.csrf },
        data: { mode: "live" },
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await request.post("/api/settings", {
        headers: { "X-Scout-Token": data.csrf },
        data: {
          perGame: 0,
          totalExposure: 1000,
          dailyLoss: 1000,
          timezone: "UTC",
        },
      })
    ).status(),
  ).toBe(400);
});

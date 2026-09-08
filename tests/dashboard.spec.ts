import { test, expect } from "@playwright/test";
import type { Dashboard } from "../src/api";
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

test("partial sale estimates stay separate from realized results and open exposure", async ({ page }) => {
  const state = await (await page.request.get("/api/state")).json() as Dashboard;
  const sample: Dashboard = {
    ...state,
    paused: true,
    mode: "practice",
    positions: [{ id: "partial-position", team: "Owls", title: "Owls at Bears", quantity: 50,
      entry: 700, target: 1400, bid: 1000, cost: 38000, value: null,
      status: "Exit partially filled; retrying remaining contracts", openedAt: Date.now() - 3600000 }],
    metrics: { committed: 88000, realized: 1000, today: 1000, trades: 9 },
    performance: {
      mode: "practice", realizedNetMicros: 100000, todayNetMicros: 100000,
      realizedGrossMicros: 450000, realizedFeesMicros: 350000, recordedFeesMicros: 500000,
      feesComplete: true, closedTrades: 3, wins: 1, losses: 1, breakeven: 1, unclassifiedClosed: 0,
      openPositions: 1, openCostMicros: 3800000, pendingPurchaseMicros: 5000000,
      partialExitPositions: 1, unresolvedOrders: 1, pendingExitOrders: 1, underfilledOrders: 2,
      liquidation: { complete: false, netMicros: null, pricedNetMicros: 170000,
        sellableQuantity: 10, unpricedQuantity: 40, estimatedSaleFeesMicros: 70000 },
      holdings: [{ holdingId: "partial-position", quantity: 50, soldQuantity: 10,
        paidFeesMicros: 500000, realizedNetMicros: 100000, realizedGrossMicros: 450000,
        realizedFeesMicros: 350000, closed: false, partialExit: true, unresolvedExit: true,
        closeReason: null, liquidation: { status: "partial", sellableQuantity: 10,
          unpricedQuantity: 40, grossProceedsMicros: 1000000, estimatedSaleFeesMicros: 70000,
          netProceedsMicros: 930000, pricedNetMicros: 170000, netMicros: null } }],
    },
  };
  await page.route("**/api/state", (route) => route.fulfill({ json: sample }));
  await page.goto("/");
  await expect(page.getByText("3 completed practice trades", { exact: true })).toBeVisible();
  const results = page.getByRole("region", { name: "Results after fees" });
  await expect(results.getByText("PRACTICE RESULTS", { exact: true })).toBeVisible();
  await expect(results.getByText("Simulated realized net").locator("strong")).toHaveText("$0.10");
  await expect(results.getByText("Fees on realized activity").locator("strong")).toHaveText("$0.35");
  await expect(results.getByText("Full result unavailable", { exact: true })).toBeVisible();
  await expect(results.getByText("$0.17 on the priced portion only", { exact: true })).toBeVisible();
  await expect(results.getByText("Reserved for pending buys", { exact: true }).locator("..")).toContainText("$5.00");
  await page.screenshot({ path: test.info().outputPath("performance-desktop.png"), fullPage: true });
  await page.getByRole("button", { name: /^Positions/ }).click();
  const position = page.getByRole("article", { name: "Owls position" });
  await expect(position.getByText("Sale proceeds after fees", { exact: true }).locator("..")).toContainText("$0.93");
  await expect(position.getByText("Net gain / loss on all remaining", { exact: true }).locator("..")).toContainText("—");
  await expect(position.getByText(/40 contracts remain without a sale value/)).toBeVisible();
  await expect(position.getByText("10 contracts sold so far", { exact: true })).toBeVisible();
  await expect(position.getByText("Exit awaiting confirmation; remaining contracts stay open.", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("positions-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("positions-mobile.png"), fullPage: true });
  // This response-only fixture checks labels; it never enables a real account.
  sample.mode = "live";
  sample.performance.mode = "live";
  await page.reload();
  await expect(page.getByRole("region", { name: "Results after fees" }).getByText("Fees paid", { exact: true })).toBeVisible();
  await expect(page.getByText("CONFIRMED RESULTS", { exact: true })).toBeVisible();
  await expect(page.getByText("PRACTICE RESULTS", { exact: true })).toHaveCount(0);
});

test("price feed shows streaming, reconnection fallback, and practice credential guidance", async ({ page }) => {
  const state = await (await page.request.get("/api/state")).json() as Dashboard;
  state.health.feed = {
    state: "live", message: "Price changes arrive as the exchange publishes them.",
    subscribedMarkets: 8, readyMarkets: 8, lastMessageAt: Date.now(), reconnects: 0,
  };
  await page.route("**/api/state", (route) => route.fulfill({ json: state }));
  await page.goto("/");
  await expect(page.getByText("Streaming prices", { exact: true })).toBeVisible();
  await expect(page.getByText(/8 of 8 markets synced/)).toBeVisible();
  state.health.feed = {
    ...state.health.feed, state: "reconnecting", readyMarkets: 0, reconnects: 1,
    message: "The stream disconnected. Fresh polling prices are used while reconnecting.",
  };
  await expect(page.getByText("Reconnecting · polling fallback", { exact: true })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText("Streaming prices", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByText(/Connect an API key to use streaming prices in Practice too/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Review & enable live" })).toBeDisabled();
});

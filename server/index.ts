import express from "express";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { z } from "zod";
import { Engine } from "./engine.ts";
import { Store, defaultDataDir } from "./store.ts";
import { strategyConfigSchema } from "./strategy-config.ts";

const port = Number(process.env.SCOUT_PORT || 3210);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error("SCOUT_PORT must be an integer between 1024 and 65535.");
const csrf = randomBytes(32).toString("hex");
function initialize() {
  try {
    const store = new Store(defaultDataDir());
    const engine = new Engine(store, {
      offline: process.env.SCOUT_TEST_OFFLINE === "1",
    });
    return { store, engine };
  } catch (error) {
    const alreadyRunning =
      error instanceof Error && error.message.startsWith("Scout is already");
    console.error(
      alreadyRunning
        ? error.message
        : "Scout could not open its saved data. Close any other Scout launcher and check the data-folder instructions in README.md.",
    );
    process.exit(1);
  }
}
const { engine } = initialize();
const app = express();
app.disable("x-powered-by");
const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
const origins = new Set([...hosts].map((h) => `http://${h}`));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  if (!hosts.has(req.headers.host || ""))
    return res
      .status(403)
      .json({ error: "This app only accepts local requests." });
  if (req.headers.origin && !origins.has(req.headers.origin))
    return res
      .status(403)
      .json({ error: "Requests must come from your local Scout dashboard." });
  if (req.headers["sec-fetch-site"] === "cross-site")
    return res
      .status(403)
      .json({ error: "Cross-site requests are not allowed." });
  if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const token = req.get("X-Scout-Token") || "";
    if (
      !/^[a-f0-9]{64}$/.test(token) ||
      !timingSafeEqual(Buffer.from(token), Buffer.from(csrf))
    )
      return res
        .status(403)
        .json({ error: "Refresh the dashboard before making changes." });
    if (!req.is("application/json"))
      return res.status(415).json({ error: "Send a JSON request." });
  }
  next();
});
app.use(express.json({ limit: "16kb" }));
app.get("/api/health", (_req, res) =>
  res.json({ ok: true, application: "first-half-scout", version: "1.2.0" }),
);
app.get("/api/state", (_req, res) => res.json(engine.snapshot(csrf)));
const amount = z.number().int().min(100).max(10_000_000); // Explicit single-user guard against accidental giant inputs.
function action<T>(
  schema: z.ZodType<T>,
  handler: (body: T) => Promise<void> | void,
  beforeQueue?: (body: T) => void,
) {
  return async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    try {
      const parsed = schema.safeParse(req.body);
      if (!parsed.success)
        return res.status(400).json({
          error:
            "Check the form values. Amounts must be positive, with no more than two decimal places.",
        });
      beforeQueue?.(parsed.data);
      await engine.exclusive(() => handler(parsed.data));
      res.json({ ok: true });
    } catch (e) {
      next(e);
    }
  };
}
app.post(
  "/api/control",
  action(
    z.object({ action: z.enum(["pause", "resume", "close"]) }).strict(),
    (b) => engine.control(b.action),
    (b) => {
      if (b.action === "pause" || b.action === "close") engine.requestPause();
    },
  ),
);
app.post(
  "/api/settings",
  action(
    z
      .object({
        perGame: amount.multipleOf(100),
        totalExposure: amount.multipleOf(100),
        dailyLoss: amount.multipleOf(100),
        timezone: z.string().min(1).max(100),
      })
      .strict(),
    (b) => engine.setSettings(b),
  ),
);
app.post(
  "/api/strategy",
  action(strategyConfigSchema, (b) => engine.setStrategy(b)),
);
app.post(
  "/api/mode",
  action(
    z
      .object({
        mode: z.enum(["practice", "live"]),
        confirmation: z.string().optional(),
      })
      .strict(),
    (b) => engine.setMode(b.mode, b.confirmation),
  ),
);
app.post(
  "/api/credentials",
  action(
    z
      .object({
        keyId: z.string().min(1).max(200),
        privateKeyPath: z.string().min(1).max(1500),
      })
      .strict(),
    (b) => engine.setCredentials(b),
  ),
);
app.use("/api", (_req, res) =>
  res.status(404).json({ error: "Unknown action." }),
);
const client = resolve(process.cwd(), "dist/client");
if (!existsSync(join(client, "index.html")))
  throw new Error("Build the app first: npm run build");
app.use(express.static(client, { index: "index.html", etag: true }));
app.get("/{*path}", (_req, res) => res.sendFile(join(client, "index.html")));
app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    const message =
      err instanceof Error
        ? err.message
        : "The request could not be completed.";
    // Deliberately never include body, credentials, paths, or stack traces in logs.
    const safe = message.startsWith("Unexpected")
      ? "The request could not be read."
      : message;
    res.status(400).json({ error: safe });
  },
);
const server = app.listen(port, "127.0.0.1", () => {
  console.log(`First Half Scout is ready at http://127.0.0.1:${port}`);
  console.log(
    "New purchases start paused. Keep this launcher running to manage positions.",
  );
  engine.start();
});
server.on("error", async () => {
  console.error(
    "Could not start Scout. Another instance may already be running on this port.",
  );
  await engine.stop();
  process.exitCode = 1;
});
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  await engine.stop();
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

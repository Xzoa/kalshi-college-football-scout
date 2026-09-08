import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
const isWindows = process.platform === "win32";

if (nodeMajor !== 24 || nodeMinor < 14) {
  console.error(
    `College Football Scout needs Node.js 24.14 or later within the 24.x release line. This computer is using ${process.version}.`,
  );
  console.error(
    "Install Node.js 24 LTS with npm from https://nodejs.org/, then reopen the launcher.",
  );
  process.exit(1);
}

if (existsSync(path.join(projectDir, ".env"))) {
  try {
    process.loadEnvFile(path.join(projectDir, ".env"));
  } catch {
    console.error(
      "The optional .env file could not be read. Check its format against .env.example.",
    );
    process.exit(1);
  }
}

const port = Number(process.env.SCOUT_PORT || 3210);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error(
    "SCOUT_PORT must be a whole number between 1024 and 65535. The default is 3210.",
  );
  process.exit(1);
}
const localUrl = `http://127.0.0.1:${port}`;
const serverEntry = path.join(projectDir, "dist", "server", "index.js");
// npm build scripts must find the same Node that is running this launcher.
// Keep a single PATH key: Windows environment keys are case-insensitive.
const launchEnv = { ...process.env };
const pathKeys = Object.keys(launchEnv).filter(
  (key) => key.toLowerCase() === "path",
);
const inheritedPath = pathKeys
  .map((key) => launchEnv[key])
  .filter(Boolean)
  .join(path.delimiter);
for (const key of pathKeys) delete launchEnv[key];
launchEnv.PATH = [path.dirname(process.execPath), inheritedPath]
  .filter(Boolean)
  .join(path.delimiter);

async function readOptional(file) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

function npmCommand(args) {
  const npmCandidates = [
    process.env.npm_execpath?.endsWith("npm-cli.js")
      ? process.env.npm_execpath
      : undefined,
    path.join(
      path.dirname(process.execPath),
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    ),
    path.resolve(
      path.dirname(process.execPath),
      "..",
      "lib",
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    ),
  ];
  const npmCli = npmCandidates.find(
    (candidate) => candidate && existsSync(candidate),
  );
  if (npmCli)
    return {
      executable: process.execPath,
      args: [npmCli, ...args],
      env: launchEnv,
    };

  const npmNames = isWindows ? ["npm.cmd", "npm.exe", "npm.bat"] : ["npm"];
  const npmOnPath = launchEnv.PATH.split(path.delimiter)
    .filter(Boolean)
    .map((directory) => directory.replace(/^"(.*)"$/, "$1"))
    .flatMap((directory) => npmNames.map((name) => path.join(directory, name)))
    .find((candidate) => existsSync(candidate));
  if (npmOnPath) {
    // Windows .cmd wrappers need cmd.exe; npm's arguments below are fixed verbs.
    return isWindows && /\.(?:cmd|bat)$/i.test(npmOnPath)
      ? {
          executable: process.env.ComSpec || "cmd.exe",
          args: ["/d", "/s", "/c", `npm ${args.join(" ")}`],
          env: launchEnv,
        }
      : { executable: npmOnPath, args, env: launchEnv };
  }

  const bundledPnpmWrapper = path.resolve(
    path.dirname(process.execPath),
    "..",
    "..",
    "bin",
    "fallback",
    "pnpm.cmd",
  );
  const bundledPnpmCli = path.resolve(
    path.dirname(process.execPath),
    "..",
    "node_modules",
    "pnpm",
    "bin",
    "pnpm.mjs",
  );
  if (
    isWindows &&
    existsSync(bundledPnpmWrapper) &&
    existsSync(bundledPnpmCli)
  ) {
    console.log(
      "Using the npm package from the official registry with the bundled Node runtime…",
    );
    // Invoke the known wrapper's JavaScript entry directly to avoid shell quoting.
    return {
      executable: process.execPath,
      args: [bundledPnpmCli, "--package=npm@11", "dlx", "npm", ...args],
      env: { ...launchEnv, pnpm_config_pm_on_fail: "ignore" },
    };
  }
  throw new Error(
    "npm could not be found. Install Node.js 24 LTS with npm included, then reopen the launcher.",
  );
}

function runNpm(args) {
  const command = npmCommand(args);
  return new Promise((resolve, reject) => {
    const child = spawn(command.executable, command.args, {
      cwd: projectDir,
      env: command.env,
      stdio: "inherit",
      windowsHide: true,
    });
    child.on("error", () =>
      reject(
        new Error(
          "npm could not be started. Install Node.js with npm included, then reopen the launcher.",
        ),
      ),
    );
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : reject(
            new Error(
              args[0] === "ci"
                ? "Dependency setup did not finish. Check your internet connection and that npm is installed, then launch again."
                : "The app could not be built. Read the message above and check README.md for troubleshooting.",
            ),
          ),
    );
  });
}

async function sourceFingerprint() {
  const hash = createHash("sha256");
  const includedRoots = new Set([
    "src",
    "server",
    "client",
    "shared",
    "web",
    "public",
  ]);
  async function visit(directory, relative = "") {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const itemRelative = path.join(relative, entry.name);
      const itemPath = path.join(directory, entry.name);
      if (entry.isDirectory() && (relative || includedRoots.has(entry.name))) {
        await visit(itemPath, itemRelative);
      } else if (
        entry.isFile() &&
        (relative || /\.(?:[cm]?[jt]sx?|json|css|html)$/.test(entry.name))
      ) {
        hash.update(itemRelative.replaceAll("\\", "/"));
        hash.update(await readFile(itemPath));
      }
    }
  }
  await visit(projectDir);
  hash.update(`${process.platform}:${process.arch}:${nodeMajor}`);
  return hash.digest("hex");
}

async function openBrowser() {
  if (process.env.SCOUT_NO_BROWSER === "1") return;
  const command = isWindows
    ? "rundll32.exe"
    : process.platform === "darwin"
      ? "open"
      : "xdg-open";
  const args = isWindows
    ? ["url.dll,FileProtocolHandler", localUrl]
    : [localUrl];
  const browser = spawn(command, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  browser.on("error", () =>
    console.log(`Open ${localUrl} in your browser to use the dashboard.`),
  );
  browser.on("exit", (code) => {
    if (code)
      console.log(`Open ${localUrl} in your browser to use the dashboard.`);
  });
  browser.unref();
}

async function waitForServer(server) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (!server.pid || server.exitCode !== null || server.signalCode !== null)
      return;
    try {
      const response = await fetch(`${localUrl}/api/health`, {
        signal: AbortSignal.timeout(1000),
      });
      if (
        response.ok &&
        (await response.json()).application === "first-half-scout"
      ) {
        console.log(`Dashboard ready: ${localUrl}`);
        await openBrowser();
        return;
      }
    } catch {
      // Startup may still be opening the local database and loading configuration.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  console.log(
    `The browser has not opened yet. Review the server messages above, then try ${localUrl}.`,
  );
}

async function main() {
  console.log("\nCollege Football Scout");
  console.log(
    "Preparing your local dashboard. Keep this window open while Scout runs.\n",
  );
  const lockPath = path.join(projectDir, "package-lock.json");
  if (!existsSync(lockPath)) {
    throw new Error(
      "package-lock.json is missing. Download a complete copy of the repository before starting.",
    );
  }
  const installHash = createHash("sha256")
    .update(await readFile(lockPath))
    .update(`${process.platform}:${process.arch}:${nodeMajor}`)
    .digest("hex");
  const installStamp = path.join(
    projectDir,
    "node_modules",
    ".scout-install-hash",
  );
  let installed = false;
  if ((await readOptional(installStamp)).trim() !== installHash) {
    console.log(
      "Installing app dependencies. First setup may take a few minutes…",
    );
    await runNpm(["ci"]);
    await writeFile(installStamp, installHash, "utf8");
    installed = true;
  }
  const fingerprint = await sourceFingerprint();
  const buildStamp = path.join(projectDir, "dist", ".scout-build-hash");
  if (
    installed ||
    !existsSync(serverEntry) ||
    (await readOptional(buildStamp)).trim() !== fingerprint
  ) {
    console.log("Building the dashboard…");
    await runNpm(["run", "build"]);
    if (!existsSync(serverEntry))
      throw new Error(
        "The build finished without the server file. Check the complete repository and build output above.",
      );
    await mkdir(path.dirname(buildStamp), { recursive: true });
    await writeFile(buildStamp, fingerprint, "utf8");
  }
  console.log(`\nStarting Scout at ${localUrl}`);
  console.log("Press Ctrl+C in this window to stop the app.\n");
  const server = spawn(process.execPath, [serverEntry], {
    cwd: projectDir,
    env: launchEnv,
    stdio: "inherit",
    windowsHide: true,
  });
  server.on("error", () => {
    console.error(
      "Scout could not start. Check README.md for troubleshooting.",
    );
    process.exitCode = 1;
  });
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      if (!stopping) {
        stopping = true;
        server.kill(signal);
      }
    });
  }
  server.on("exit", (code) => {
    if (!stopping && code)
      console.error(
        "Scout stopped before it could continue. Read the server message above for the cause.",
      );
    process.exitCode = stopping ? 0 : (code ?? 1);
  });
  await waitForServer(server);
}

main().catch((error) => {
  console.error(`\n${error.message}`);
  process.exitCode = 1;
});

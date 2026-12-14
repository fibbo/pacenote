// Takes the README screenshots from made-up demo data, with headless Chrome.
// Usage: npm run screenshots. Set CHROME to the browser's path if it is not found.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Index } from "../src/data-format.ts";
import { todayLocal } from "../src/days.ts";
import { writeDemoData } from "./demo-data.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "docs", "screenshots");
const WIDTH = 1440;
const TIMEOUT_MS = 30_000;

interface Shot {
  file: string;
  hash: string;
  /** JavaScript that is true once the page is ready */
  ready: string;
  /** JavaScript for where the picture ends, in CSS px */
  bottom: string;
}

const SHOTS = (activityId: number): Shot[] => [
  {
    file: "coach.webp",
    hash: "#/",
    ready: `document.querySelectorAll(".charts canvas").length >= 4`,
    bottom: `document.querySelector(".charts").closest(".card").getBoundingClientRect().bottom + 24`,
  },
  {
    file: "activity.webp",
    hash: `#/a/${activityId}`,
    ready: `document.querySelectorAll(".chart canvas").length >= 2 &&
      document.querySelectorAll(".leaflet-tile-loaded").length >= 6 &&
      !document.querySelector(".leaflet-tile:not(.leaflet-tile-loaded)")`,
    // Ends after the heart rate and pace charts
    bottom: `document.querySelectorAll(".chart")[1].getBoundingClientRect().bottom + 12`,
  },
];

function chromePath(): string {
  const candidates = [
    process.env.CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ];
  const found = candidates.find((path) => path && existsSync(path));
  if (!found)
    throw new Error(
      "Google Chrome was not found. Set CHROME to the path of its program.",
    );
  return found;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("No free port")),
      );
    });
  });
}

/** Calls `check` until it returns a value, or throws after TIMEOUT_MS */
async function waitFor<T>(
  what: string,
  check: () => Promise<T | undefined>,
): Promise<T> {
  const end = Date.now() + TIMEOUT_MS;
  while (Date.now() < end) {
    const value = await check().catch(() => undefined);
    if (value !== undefined) return value;
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** A minimal Chrome DevTools Protocol client for one page */
class Page {
  #socket: WebSocket;
  #nextId = 1;
  #pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (error: Error) => void }
  >();

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
  }

  static async open(debuggerUrl: string): Promise<Page> {
    const socket = new WebSocket(debuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    return new Page(socket);
  }

  send(method: string, params: object = {}): Promise<any> {
    const id = this.#nextId++;
    this.#socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) =>
      this.#pending.set(id, { resolve, reject }),
    );
  }

  async evaluate(expression: string): Promise<unknown> {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.text);
    return result.value;
  }

  setSize(height: number) {
    return this.send("Emulation.setDeviceMetricsOverride", {
      width: WIDTH,
      height: Math.ceil(height),
      // 0 keeps Chrome's own scale: an emulated one leaves gaps between map tiles
      deviceScaleFactor: 0,
      mobile: false,
    });
  }

  close() {
    this.#socket.close();
  }
}

async function startServer(dataDir: string) {
  const port = await freePort();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PACENOTE_DATA_DIR: dataDir,
  };
  // Without the key the demo can never sync real activities into it
  delete env.GARMIN_API_KEY;
  const server = spawn(
    process.execPath,
    [join(ROOT, "server", "serve.ts"), "--port", String(port)],
    { env, stdio: "ignore" },
  );
  const url = `http://localhost:${port}/`;
  await waitFor("the server", async () =>
    (await fetch(url)).ok ? true : undefined,
  );
  return { server, url };
}

/** Stops before any picture is taken unless the server returns exactly the demo activities */
async function checkServesDemo(url: string, activityIds: number[]) {
  const index = (await (await fetch(`${url}data/index.json`)).json()) as Index;
  const served = index.activities.map((a) => a.id).sort((a, b) => a - b);
  const demo = [...activityIds].sort((a, b) => a - b);
  if (served.length !== demo.length || served.some((id, i) => id !== demo[i]))
    throw new Error(
      "The server returns other activities than the demo data, so no screenshots were taken.",
    );
}

async function startChrome(profileDir: string) {
  const chrome = spawn(
    chromePath(),
    [
      "--headless=new",
      `--user-data-dir=${profileDir}`,
      "--remote-debugging-port=0",
      "--hide-scrollbars",
      "--force-device-scale-factor=2",
      "--no-first-run",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let log = "";
  chrome.stderr!.on("data", (chunk: Buffer) => (log += chunk));
  const port = await waitFor(
    "Chrome",
    async () => log.match(/DevTools listening on ws:\/\/[^:]+:(\d+)\//)?.[1],
  );
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  const targets = (await response.json()) as {
    type: string;
    webSocketDebuggerUrl: string;
  }[];
  const target = targets.find((t) => t.type === "page");
  if (!target) throw new Error("Chrome has no page open");
  return { chrome, page: await Page.open(target.webSocketDebuggerUrl) };
}

async function shoot(page: Page, url: string, shot: Shot) {
  const ready = () =>
    waitFor(shot.file, async () =>
      (await page.evaluate(
        `document.fonts.status === "loaded" && (${shot.ready})`,
      ))
        ? true
        : undefined,
    );
  // Measures the height on a tall page, then loads it again at that height
  await page.setSize(2000);
  await page.send("Page.navigate", { url: url + shot.hash });
  await ready();
  await page.setSize(Number(await page.evaluate(shot.bottom)));
  await page.send("Page.reload");
  await ready();
  // Lets the charts draw and the map tiles fade in
  await sleep(800);
  const { data } = await page.send("Page.captureScreenshot", {
    format: "webp",
    quality: 85,
  });
  writeFileSync(join(OUT, shot.file), Buffer.from(data, "base64"));
  console.log(`Wrote docs/screenshots/${shot.file}`);
}

function stop(child: ChildProcess): Promise<unknown> {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve();
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  return exited;
}

async function main() {
  const work = mkdtempSync(join(tmpdir(), "pacenote-screenshots-"));
  const children: ChildProcess[] = [];
  try {
    const dataDir = join(work, "data");
    const demo = writeDemoData(dataDir, todayLocal());
    const { server, url } = await startServer(dataDir);
    children.push(server);
    await checkServesDemo(url, demo.activityIds);
    const { chrome, page } = await startChrome(join(work, "chrome"));
    children.push(chrome);
    await page.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: "dark" }],
    });
    for (const shot of SHOTS(demo.recordedId)) await shoot(page, url, shot);
    page.close();
  } finally {
    await Promise.all(children.map(stop));
    rmSync(work, { recursive: true, force: true });
  }
}

await main();

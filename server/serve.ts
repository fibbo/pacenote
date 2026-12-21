// Serves Pacenote on http://localhost:8000, only to 127.0.0.1, with the API the page uses.
// One run goes at a time (a sync, a plan update or adding uploaded .fit and .zip files), and each request for it streams its SyncEvents as JSON lines.
// The keys in the settings never leave the server.
//
// Usage: npm run serve [-- --port 8000 --open]
import { type ChildProcess, execFile, fork } from "node:child_process";
import {
  createReadStream,
  mkdtempSync,
  rmSync,
  type Stats,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { Readable } from "node:stream";
import { parseArgs } from "node:util";
import {
  RUN_KIND_HEADER,
  type RunKind,
  type SyncEvent,
  UPLOAD_BUSY,
} from "../src/data-format.ts";
import { todayLocal } from "../src/days.ts";
import {
  ClaudeError,
  findClaude,
  garminMcpConfig,
  runClaude,
} from "./claude.ts";
import { askCoach, coachName } from "./ask-coach.ts";
import { CoachError } from "./coach-error.ts";
import { DATA_DIR, upgradeIndex, UserError, writeCoach } from "./data-dir.ts";
import {
  applyUpdate,
  readSettings,
  SettingsError,
  settingsView,
  writeSettings,
} from "./settings.ts";
import { UPLOAD_NAMES } from "./upload.ts";
import { WORKOUT_SCHEMA, WORKOUT_SYSTEM_PROMPT } from "./workout-prompt.ts";
import { SendError, sendWorkout } from "./workout.ts";

const ROOT = join(import.meta.dirname, "..");
/** The page, built into dist/ by `npm run build` */
const DIST = join(ROOT, "dist");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".fit": "application/octet-stream",
};

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "8000" },
    open: { type: "boolean", default: false },
  },
});
const port = Number(values.port);
const url = `http://localhost:${port}/`;
/** Other host names could point here through DNS rebinding, so only these are served. */
const HOSTS = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);

interface SyncRun {
  kind: RunKind;
  child: ChildProcess;
  /** Runs once when the run ends or the server stops */
  onEnd?: () => void;
  events: SyncEvent[];
  listeners: Set<(event: SyncEvent | null) => void>;
}
/** The sync that is running, if any */
let current: SyncRun | null = null;

function logLine(event: SyncEvent): string {
  if (event.type === "progress")
    return `  ${event.done}/${event.total} ${event.text}`;
  return event.type === "saved" ? "Saved" : event.text;
}

/** A group of its own lets stopRun stop the run with all it started. Windows has no process groups. */
const DETACHED = process.platform !== "win32";

function startSync(kind: RunKind, args: string[], onEnd?: () => void): SyncRun {
  const child = fork(join(import.meta.dirname, "sync.ts"), args, {
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    detached: DETACHED,
  });
  const run: SyncRun = {
    kind,
    child,
    onEnd,
    events: [],
    listeners: new Set(),
  };
  current = run;
  const emit = (event: SyncEvent | null) => {
    if (event) {
      run.events.push(event);
      console.log(logLine(event));
    }
    run.listeners.forEach((listener) => listener(event));
  };
  child.on("message", (event: SyncEvent) => emit(event));
  child.on("error", (error) => console.error(error));
  child.on("close", (code) => {
    const ended = run.events.some(
      (e) => e.type === "done" || e.type === "error",
    );
    if (!ended)
      emit({
        type: "error",
        text: `The sync stopped unexpectedly (exit code ${code}). The terminal running the server shows the details.`,
      });
    current = null;
    run.onEnd?.();
    emit(null);
  });
  console.log(`Run started (${kind})`);
  return run;
}

function streamSync(res: ServerResponse, run: SyncRun) {
  res.writeHead(200, {
    "Content-Type": "application/x-ndjson",
    "Cache-Control": "no-store",
    [RUN_KIND_HEADER]: run.kind,
  });
  const write = (event: SyncEvent | null) => {
    if (event) res.write(`${JSON.stringify(event)}\n`);
    else {
      run.listeners.delete(write);
      res.end();
    }
  };
  run.events.forEach(write);
  run.listeners.add(write);
  res.on("close", () => run.listeners.delete(write));
}

/** The files of data/ the page may read. settings.json is not one of them. */
const DATA_FILES = /^(index|health|coach|plan|workouts)\.json$|^fit\/\d+\.fit$/;

function serveFile(req: IncomingMessage, res: ServerResponse, path: string) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return send(res, 400, "Bad request");
  }
  let file: string;
  if (decoded.startsWith("/data/")) {
    const name = decoded.slice("/data/".length);
    if (!DATA_FILES.test(name)) return send(res, 404, "Not found");
    file = join(DATA_DIR, name);
  } else {
    // The leading "/" keeps ".." from leaving the folder
    file = join(DIST, normalize(decoded).slice(1) || "index.html");
  }
  let stats: Stats;
  try {
    stats = statSync(file);
  } catch {
    return send(res, 404, "Not found");
  }
  if (!stats.isFile()) return send(res, 404, "Not found");
  const etag = `"${stats.size.toString(36)}-${stats.mtimeMs.toString(36)}"`;
  const headers = {
    "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    // Always check for a newer version, but skip the download when it hasn't changed
    "Cache-Control": "no-cache",
    ETag: etag,
  };
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(200, { ...headers, "Content-Length": stats.size });
  if (req.method === "HEAD") return res.end();
  createReadStream(file).pipe(res);
}

function send(res: ServerResponse, status: number, text: string) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text);
}

const MAX_NOTES = 10_000;
/** Enough for 10000 characters of any script, plus the JSON around them */
const MAX_BODY = MAX_NOTES * 4 + 1000;

/** The body as text, or null when it is over the cap. Stops reading at the cap. */
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers["content-length"]) > MAX_BODY) return resolve(null);
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        req.removeAllListeners("data");
        resolve(null);
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
    req.on("aborted", () => reject(new Error("The request was aborted")));
  });
}

async function saveCoach(req: IncomingMessage, res: ServerResponse) {
  try {
    const body = await readBody(req);
    if (body === null) {
      res.writeHead(400, {
        "Content-Type": "text/plain; charset=utf-8",
        Connection: "close",
      });
      return res.end("The request is too large", () => req.destroy());
    }
    let notes: unknown;
    try {
      notes = (JSON.parse(body) as { notes?: unknown } | null)?.notes;
    } catch {
      return send(res, 400, "The body must be JSON");
    }
    if (typeof notes !== "string")
      return send(res, 400, 'The body must be {"notes": text}');
    if (notes.length > MAX_NOTES)
      return send(
        res,
        400,
        `The notes can have at most ${MAX_NOTES} characters`,
      );
    const coach = writeCoach(DATA_DIR, notes);
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(coach));
  } catch (error) {
    console.error(error);
    if (!res.headersSent) send(res, 500, "The notes could not be saved");
    else res.end();
  }
}

function sendJson(res: ServerResponse, data: unknown) {
  res.writeHead(200, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}

/** Browsers add Origin to cross-site requests, and Sec-Fetch-Site to all of them. */
function isForeignRead(req: IncomingMessage, host: string) {
  const { origin } = req.headers;
  const site = req.headers["sec-fetch-site"];
  return (
    (origin !== undefined && origin !== `http://${host}`) ||
    (site !== undefined && site !== "same-origin" && site !== "none")
  );
}

async function handleSettings(
  req: IncomingMessage,
  res: ServerResponse,
  host: string,
) {
  try {
    if (req.method === "GET") {
      if (isForeignRead(req, host)) return send(res, 403, "Not allowed");
      return sendJson(
        res,
        settingsView(
          readSettings(DATA_DIR),
          process.env,
          findClaude() !== null,
        ),
      );
    }
    if (req.method !== "PUT") return send(res, 405, "Not allowed");
    if (req.headers.origin !== `http://${host}`)
      return send(res, 403, "Not allowed");
    const body = await readBody(req);
    if (body === null) return send(res, 400, "The request is too large");
    let update: unknown;
    try {
      update = JSON.parse(body);
    } catch {
      return send(res, 400, "The body must be JSON");
    }
    // No await from here on, so two PUTs at once can't overwrite each other
    const updated = applyUpdate(readSettings(DATA_DIR), update);
    writeSettings(DATA_DIR, updated);
    sendJson(res, settingsView(updated, process.env, findClaude() !== null));
  } catch (error) {
    if (error instanceof SettingsError) return send(res, 400, error.message);
    if (error instanceof UserError) return send(res, 500, error.message);
    console.error(error);
    if (!res.headersSent) send(res, 500, "The settings could not be saved");
    else res.end();
  }
}

const TEST_SCHEMA = {
  type: "object",
  properties: { ok: { type: "boolean" } },
  required: ["ok"],
  additionalProperties: false,
};

async function testCoach(res: ServerResponse) {
  const started = Date.now();
  try {
    const name = coachName(readSettings(DATA_DIR).coach);
    const answer = await askCoach({
      out: DATA_DIR,
      systemPrompt:
        "You check that a connection works. Answer only with the JSON asked for.",
      prompt: 'Answer with {"ok": true}.',
      schema: TEST_SCHEMA,
      timeoutMs: 120_000,
      what: "answer",
    });
    if ((answer as { ok?: unknown }).ok !== true)
      return sendJson(res, {
        ok: false,
        error: `${name} answered, but not as expected.`,
      });
    sendJson(res, { ok: true, ms: Date.now() - started });
  } catch (error) {
    if (error instanceof CoachError || error instanceof UserError)
      return sendJson(res, { ok: false, error: error.message });
    console.error(error);
    if (!res.headersSent) send(res, 500, "The test could not run");
    else res.end();
  }
}

const WORKOUT_TOOLS = [
  "upload_workout",
  "schedule_workout",
  "unschedule_workout",
  "delete_workout",
  "push_workout_to_device",
  "get_devices",
].map((tool) => `mcp__garmin__${tool}`);
let sendingWorkout = false;

async function sendToWatch(req: IncomingMessage, res: ServerResponse) {
  if (sendingWorkout) return send(res, 409, "A workout is being sent already.");
  sendingWorkout = true;
  try {
    let body: { sessionId?: unknown; travel?: unknown } | null = null;
    try {
      body = JSON.parse((await readBody(req)) ?? "");
    } catch {
      // handled below
    }
    const { sessionId, travel } = body ?? {};
    if (typeof sessionId !== "string" || typeof travel !== "boolean")
      return send(
        res,
        400,
        'The body must be {"sessionId": text, "travel": true or false}',
      );
    console.log(`Sending session ${sessionId} to the watch`);
    const sent = await sendWorkout({
      out: DATA_DIR,
      sessionId,
      travel,
      today: todayLocal(),
      run: (prompt) =>
        runClaude({
          bin: findClaude(),
          prompt,
          systemPrompt: WORKOUT_SYSTEM_PROMPT,
          schema: WORKOUT_SCHEMA,
          timeoutMs: 180_000,
          what: "workout",
          mcp: { config: garminMcpConfig(), allowedTools: WORKOUT_TOOLS },
        }),
    });
    console.log(`Sent session ${sessionId} as workout ${sent.workoutId}`);
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(sent));
  } catch (error) {
    if (error instanceof SendError || error instanceof ClaudeError) {
      console.log(error.message);
      send(res, error instanceof SendError ? error.status : 502, error.message);
    } else {
      console.error(error);
      if (!res.headersSent) send(res, 500, "The workout could not be sent");
      else res.end();
    }
  } finally {
    sendingWorkout = false;
  }
}

const MB = 1024 * 1024;
// PACENOTE_MAX_UPLOAD_BYTES sets a smaller cap in tests
const MAX_UPLOAD = Number(process.env.PACENOTE_MAX_UPLOAD_BYTES) || 200 * MB;
const capText =
  MAX_UPLOAD < MB ? `${MAX_UPLOAD} bytes` : `${Math.floor(MAX_UPLOAD / MB)} MB`;
const TOO_LARGE = `The files are larger than ${capText} together. Add them in smaller groups.`;
const MAX_NAME = 200;

class TooLarge extends Error {}

/** The request body, with an error thrown once it goes over the cap. The request stays open, so the 413 can still be sent. */
async function* capped(req: IncomingMessage) {
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_UPLOAD) throw new TooLarge();
    yield chunk;
  }
}

const LINGER_BYTES = 200 * MB;
const LINGER_MS = 5000;

/**
 * Answers without using the rest of the body, and closes the connection after it.
 * Closing with unread data can lose the answer, so the rest is read and dropped first, up to a limit.
 */
function refuse(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  text: string,
) {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    Connection: "close",
  });
  // Ending the response would close the connection, so that waits until the body is read
  res.write(text);
  let read = 0;
  const close = () => {
    if (res.writableEnded) return;
    clearTimeout(timer);
    res.end(() => req.destroy());
  };
  const timer = setTimeout(close, LINGER_MS);
  req.on("data", (chunk: Buffer) => {
    read += chunk.length;
    if (read > LINGER_BYTES) close();
  });
  req.on("end", close);
  req.resume();
}

const uploadExtension = (name: string) => {
  const extension = extname(name.toLowerCase());
  return extension === ".fit" || extension === ".zip" ? extension : ".other";
};

async function handleUpload(
  req: IncomingMessage,
  res: ServerResponse,
  host: string,
) {
  if (current) return refuse(req, res, 409, UPLOAD_BUSY[current.kind]);
  if (Number(req.headers["content-length"]) > MAX_UPLOAD)
    return refuse(req, res, 413, TOO_LARGE);
  let form: FormData;
  try {
    form = await new Request(`http://${host}/api/upload`, {
      method: "POST",
      headers: { "content-type": req.headers["content-type"] ?? "" },
      body: Readable.toWeb(Readable.from(capped(req))) as ReadableStream,
      duplex: "half",
    } as RequestInit).formData();
  } catch (error) {
    if (
      error instanceof TooLarge ||
      (error instanceof Error && error.cause instanceof TooLarge)
    )
      return refuse(req, res, 413, TOO_LARGE);
    return send(res, 400, "The upload could not be read");
  }
  const files = form.getAll("files").filter((f) => f instanceof File);
  if (!files.length) return send(res, 400, "No files were sent");
  const dir = mkdtempSync(join(tmpdir(), "pacenote-upload-"));
  try {
    const names = files.map(
      (file, index) =>
        file.name.split(/[/\\]/).pop()!.slice(0, MAX_NAME) ||
        `file ${index + 1}`,
    );
    for (const [index, file] of files.entries())
      writeFileSync(
        join(dir, `${index + 1}${uploadExtension(file.name)}`),
        new Uint8Array(await file.arrayBuffer()),
      );
    writeFileSync(join(dir, UPLOAD_NAMES), JSON.stringify(names));
    // No await from here to the start of the run, so two uploads can't both start one.
    // A run may have started during the awaits, which TypeScript does not see.
    const going = current as SyncRun | null;
    if (going) {
      rmSync(dir, { recursive: true, force: true });
      return send(res, 409, UPLOAD_BUSY[going.kind]);
    }
    const run = startSync("upload", ["--upload", dir], () =>
      rmSync(dir, { recursive: true, force: true }),
    );
    streamSync(res, run);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    console.error(error);
    if (!res.headersSent) send(res, 500, "The files could not be added");
    else res.end();
  }
}

const server = createServer((req, res) => {
  const host = req.headers.host ?? "";
  if (!HOSTS.has(host)) return send(res, 403, "Forbidden");
  const { pathname: path, searchParams } = new URL(req.url ?? "/", url);
  if (path === "/api/sync") {
    if (req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      return res.end(
        JSON.stringify({ running: !!current, kind: current?.kind ?? null }),
      );
    }
    // Other sites can send a POST to localhost too. Browsers add their origin.
    if (req.method === "POST" && req.headers.origin === `http://${host}`) {
      if (searchParams.has("join")) {
        if (!current) {
          res.writeHead(204);
          return res.end();
        }
        return streamSync(res, current);
      }
      return streamSync(
        res,
        current ??
          (searchParams.get("only") === "plan"
            ? startSync("plan", ["--only", "plan"])
            : startSync("sync", [])),
      );
    }
    return send(res, req.method === "POST" ? 403 : 405, "Not allowed");
  }
  if (path === "/api/upload") {
    if (req.method !== "POST") return send(res, 405, "Not allowed");
    if (req.headers.origin !== `http://${host}`)
      return send(res, 403, "Not allowed");
    return handleUpload(req, res, host);
  }
  if (path === "/api/settings") return handleSettings(req, res, host);
  if (path === "/api/coach/test") {
    if (req.method !== "POST") return send(res, 405, "Not allowed");
    if (req.headers.origin !== `http://${host}`)
      return send(res, 403, "Not allowed");
    return testCoach(res);
  }
  if (path === "/api/coach") {
    if (req.method !== "POST") return send(res, 405, "Not allowed");
    if (req.headers.origin !== `http://${host}`)
      return send(res, 403, "Not allowed");
    return saveCoach(req, res);
  }
  if (path === "/api/workout") {
    if (req.method !== "POST") return send(res, 405, "Not allowed");
    if (req.headers.origin !== `http://${host}`)
      return send(res, 403, "Not allowed");
    return sendToWatch(req, res);
  }
  if (req.method !== "GET" && req.method !== "HEAD")
    return send(res, 405, "Not allowed");
  serveFile(req, res, path);
});

server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(
    error.code === "EADDRINUSE"
      ? `Port ${port} is in use. Is Pacenote already running? Use --port to pick another one.`
      : error.message,
  );
  process.exit(1);
});
try {
  upgradeIndex(DATA_DIR);
} catch (error) {
  if (!(error instanceof UserError)) throw error;
  console.error(error.message);
}
/** Stops the run and the processes it started, so nothing keeps writing after the server is gone. */
function stopRun() {
  const run = current;
  current = null;
  if (!run) return;
  try {
    if (DETACHED) process.kill(-run.child.pid!, "SIGTERM");
    else run.child.kill();
  } catch {
    // already gone
  }
  run.onEnd?.();
}
process.on("exit", stopRun);
for (const [signal, code] of [
  ["SIGHUP", 129],
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const)
  process.on(signal, () => process.exit(code));
server.listen(port, "127.0.0.1", () => {
  console.log(`Pacenote is running on ${url}`);
  console.log("Press Ctrl+C to stop.");
  if (values.open)
    execFile(process.platform === "darwin" ? "open" : "xdg-open", [url]);
});

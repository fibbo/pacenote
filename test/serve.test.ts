import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingHttpHeaders, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fitFile } from "./fit-fixture.ts";

const ROOT = join(import.meta.dirname, "..");
const SERVE = join(ROOT, "server", "serve.ts");

let dir = "";
let port: number;
let serverTmp = "";
let server: ChildProcess;
const settingsFile = () => join(dir, "settings.json");

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("No free port")),
      );
    });
  });
}

/** Sends the path as it is, which `fetch` would clean up first. */
const call = (
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
) => callOn(port, method, path, headers, body);

function callOn(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<{ status: number; body: string; headers: IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, method, path, headers },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: text,
            headers: res.headers,
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

const sameOrigin = () => ({ Origin: `http://127.0.0.1:${port}` });
const GOOD_UPDATE = '{"garmin":{"apiKey":"abcdefgh3fa1"}}';
const putSettings = (body: string, headers: Record<string, string>) =>
  call("PUT", "/api/settings", headers, body);

async function stopServer(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGKILL");
  await exited;
}

/** Reads the run's stream until the plan step starts */
async function waitForPlan(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder();
  let seen = "";
  while (!seen.includes('"plan"')) {
    const { done, value } = await reader.read();
    if (done) assert.fail(`The stream ended before the plan step: ${seen}`);
    seen += decoder.decode(value, { stream: true });
  }
}

/** Starts the server on a free port. Without `bin`, `claude` can't be found. */
async function startServer(
  data: string,
  bin?: string,
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<{
  port: number;
  process: ChildProcess;
  bin: string;
  tmp: string;
}> {
  const home = mkdtempSync(join(tmpdir(), "pacenote-home-"));
  const path = mkdtempSync(join(tmpdir(), "pacenote-path-"));
  const tmp = mkdtempSync(join(tmpdir(), "pacenote-tmp-"));
  symlinkSync(process.execPath, join(path, "node"));
  if (bin) symlinkSync(bin, join(path, "claude"));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PACENOTE_DATA_DIR: data,
    PATH: path,
    HOME: home,
    TMPDIR: tmp,
    ...extraEnv,
  };
  delete env.GARMIN_API_KEY;
  const serverPort = await freePort();
  const child = spawn(process.execPath, [SERVE, "--port", String(serverPort)], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.on("exit", () => {
    rmSync(home, { recursive: true, force: true });
    rmSync(path, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
  });
  let stderr = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk) => (stderr += chunk));
  let exited = false;
  child.on("exit", () => (exited = true));
  for (let tries = 0; ; tries++) {
    if (exited)
      throw new Error(`The server stopped before it answered:\n${stderr}`);
    if (tries > 100) throw new Error("The server did not start");
    try {
      const res = await fetch(`http://127.0.0.1:${serverPort}/api/sync`);
      if (res.status === 200) break;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { port: serverPort, process: child, bin: join(path, "claude"), tmp };
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "pacenote-serve-"));
  mkdirSync(join(dir, "fit"));
  writeFileSync(join(dir, "index.json"), "{}");
  writeFileSync(join(dir, "fit", "1.fit"), "fit");
  ({ port, process: server, tmp: serverTmp } = await startServer(dir));
});

after(async () => {
  if (server) await stopServer(server);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test("serves the app's own files from data/", async () => {
  assert.equal((await call("GET", "/data/index.json")).status, 200);
  assert.equal((await call("GET", "/data/fit/1.fit")).status, 200);
});

test("does not serve any other file from data/", async () => {
  writeFileSync(settingsFile(), "{}");
  writeFileSync(join(dir, "notes.txt"), "notes");
  writeFileSync(join(dir, "fit", "1.fit.tmp"), "fit");
  for (const path of [
    "/data/settings.json",
    "/data/settings.json.tmp",
    "/data/fit/../settings.json",
    "/data/%2e%2e/package.json",
    "/data/fit/1.fit.tmp",
    "/data/notes.txt",
  ])
    assert.equal((await call("GET", path)).status, 404, path);
});

test("saves a key and never sends it back", async () => {
  rmSync(settingsFile(), { force: true });
  const res = await putSettings(GOOD_UPDATE, sameOrigin());
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).garmin.apiKey.last4, "3fa1");
  assert.ok(!res.body.includes("abcdefgh"));
  assert.equal(statSync(settingsFile()).mode & 0o777, 0o600);
});

test("refuses a PUT from another site or without an origin", async () => {
  writeFileSync(settingsFile(), '{"version":1,"garmin":{"apiKey":null}}');
  const before = readFileSync(settingsFile(), "utf8");
  const attempts: Record<string, string>[] = [
    {},
    { Origin: "http://evil.example" },
  ];
  for (const headers of attempts) {
    assert.equal((await putSettings(GOOD_UPDATE, headers)).status, 403);
    assert.equal(readFileSync(settingsFile(), "utf8"), before);
  }
});

test("shows the settings, but not to another site", async () => {
  rmSync(settingsFile(), { force: true });
  const res = await call("GET", "/api/settings");
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).garmin.apiKey.set, false);
  const other = await call("GET", "/api/settings", {
    Origin: "http://evil.example",
  });
  assert.equal(other.status, 403);
});

test("refuses a settings request that the browser marks cross-site", async () => {
  const res = await call("GET", "/api/settings", {
    "Sec-Fetch-Site": "cross-site",
  });
  assert.equal(res.status, 403);
});

test("removes a saved key", async () => {
  await putSettings(GOOD_UPDATE, sameOrigin());
  const res = await putSettings('{"remove":["garmin.apiKey"]}', sameOrigin());
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body).garmin.apiKey, { set: false });
});

test("the sync command says when no source is set up", () => {
  const out = mkdtempSync(join(tmpdir(), "pacenote-sync-"));
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.GARMIN_API_KEY;
  const result = spawnSync(
    process.execPath,
    [join(ROOT, "server", "sync.ts"), "--out", out],
    { env, encoding: "utf8" },
  );
  rmSync(out, { recursive: true, force: true });
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /No activity source is set up/);
});

test("refuses a bad update", async () => {
  const notJson = await putSettings("{", sameOrigin());
  assert.equal(notJson.status, 400);
  assert.equal(notJson.body, "The body must be JSON");
  const spaces = await putSettings('{"garmin":{"apiKey":"a b"}}', sameOrigin());
  assert.equal(spaces.status, 400);
  assert.equal(spaces.body, "The Garmin key can't contain spaces.");
});

test("reports a settings file that can't be read and leaves it alone", async () => {
  writeFileSync(settingsFile(), "not json");
  for (const res of [
    await call("GET", "/api/settings"),
    await putSettings(GOOD_UPDATE, sameOrigin()),
  ]) {
    assert.equal(res.status, 500);
    assert.match(res.body, /settings\.json can't be read/);
  }
  assert.equal(readFileSync(settingsFile(), "utf8"), "not json");
});

test("allows only GET and PUT on the settings", async () => {
  assert.equal((await call("DELETE", "/api/settings")).status, 405);
});

function coachSettings(coach: object) {
  writeFileSync(
    settingsFile(),
    JSON.stringify({ version: 1, garmin: { apiKey: null }, coach }),
  );
}

const postTest = (headers: Record<string, string>) =>
  call("POST", "/api/coach/test", headers);

async function testWithAnswer(answer: object) {
  const fake = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(answer) } }],
      }),
    );
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  try {
    const { port: fakePort } = fake.address() as { port: number };
    coachSettings({
      provider: "compatible",
      compatible: {
        address: `http://127.0.0.1:${fakePort}`,
        apiKey: null,
        model: "test-model",
      },
    });
    const res = await postTest(sameOrigin());
    assert.equal(res.status, 200);
    return JSON.parse(res.body);
  } finally {
    fake.close();
  }
}

test("the coach test answers with the time", async () => {
  const body = await testWithAnswer({ ok: true });
  assert.equal(body.ok, true);
  assert.equal(typeof body.ms, "number");
});

test("the coach test reports an answer that is not ok", async () => {
  const body = await testWithAnswer({ ok: false });
  assert.equal(body.ok, false);
  assert.match(
    body.error,
    /^The coach at 127\.0\.0\.1:\d+ answered, but not as expected\.$/,
  );
});

test("the coach test reports settings that can't be read", async () => {
  writeFileSync(settingsFile(), "{not json");
  const res = await postTest(sameOrigin());
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, false);
  assert.ok(body.error.length > 0);
});

test("the coach test reports the error", async () => {
  coachSettings({ provider: "anthropic", anthropic: { apiKey: null } });
  const res = await postTest(sameOrigin());
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, false);
  assert.match(body.error, /Add your Anthropic key/);
});

test("refuses a coach test from another site", async () => {
  assert.equal((await postTest({ Origin: "http://evil.test" })).status, 403);
  assert.equal((await postTest({})).status, 403);
});

const SLOW_CLAUDE = join(ROOT, "test", "fixtures", "fake-claude-slow.ts");

const runFit = (day = 0) =>
  fitFile({
    start: Date.UTC(2026, 5, 1 + day, 8),
    samples: Array.from({ length: 31 }, (_, i) => [i * 60, i * 150]),
    sport: "running",
  });

const uploadForm = (files: [string, Uint8Array][]) => {
  const form = new FormData();
  for (const [name, data] of files)
    form.append("files", new Blob([new Uint8Array(data)]), name);
  return form;
};

let upDir = "";
let up: Awaited<ReturnType<typeof startServer>>;
before(async () => {
  upDir = mkdtempSync(join(tmpdir(), "pacenote-serve-up-"));
  up = await startServer(upDir);
});
after(async () => {
  if (up) await stopServer(up.process);
  if (upDir) rmSync(upDir, { recursive: true, force: true });
});

const postUpload = (
  serverPort: number,
  body: FormData | string,
  headers: Record<string, string> = {
    Origin: `http://127.0.0.1:${serverPort}`,
  },
) =>
  fetch(`http://127.0.0.1:${serverPort}/api/upload`, {
    method: "POST",
    headers,
    body,
  });

async function events(res: Response) {
  const lines = (await res.text()).trim().split("\n");
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** The upload folders in a server's temp folder, which is gone once the server has stopped */
const uploadFolders = (root: string) =>
  new Set(
    existsSync(root)
      ? readdirSync(root).filter((f) => f.startsWith("pacenote-upload-"))
      : [],
  );

test("adds uploaded files and streams the run", async () => {
  const res = await postUpload(up.port, uploadForm([["run.fit", runFit()]]));
  assert.equal(res.status, 200);
  const all = await events(res);
  const last = all.at(-1);
  assert.equal(last?.type, "done", JSON.stringify(all));
  assert.match(String(last?.text), /^1 new activity/);
  const index = JSON.parse(readFileSync(join(upDir, "index.json"), "utf8"));
  assert.equal(index.activities.length, 1);
});

test("refuses an upload from another site", async () => {
  const before = uploadFolders(serverTmp);
  for (const headers of [
    { Origin: "http://evil.example" },
    {} as Record<string, string>,
  ])
    assert.equal(
      (await postUpload(up.port, uploadForm([["run.fit", runFit()]]), headers))
        .status,
      403,
    );
  assert.deepEqual(uploadFolders(serverTmp), before);
});

test("refuses an upload that can't be read or has no files", async () => {
  const garbled = await postUpload(up.port, "not a form", {
    Origin: `http://127.0.0.1:${up.port}`,
    "Content-Type": "multipart/form-data; boundary=x",
  });
  assert.equal(garbled.status, 400);
  assert.equal(await garbled.text(), "The upload could not be read");
  const none = await postUpload(up.port, new FormData());
  assert.equal(none.status, 400);
  assert.equal(await none.text(), "No files were sent");
});

test("refuses an upload while a run is going", async () => {
  const slowDir = mkdtempSync(join(tmpdir(), "pacenote-serve-slow-"));
  const slow = await startServer(slowDir, SLOW_CLAUDE);
  const before = uploadFolders(slow.tmp);
  try {
    const first = await postUpload(
      slow.port,
      uploadForm([["run.fit", runFit()]]),
    );
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("X-Pacenote-Run"), "upload");
    const reader = first.body!.getReader();
    // Wait for the plan step, so the run is surely going
    await waitForPlan(reader);
    const folders = uploadFolders(slow.tmp);
    const [runFolder] = [...folders].filter((f) => !before.has(f));
    const second = await postUpload(
      slow.port,
      uploadForm([["other.fit", runFit(1)]]),
    );
    assert.equal(second.status, 409);
    assert.equal(
      await second.text(),
      "Files are being added. Add these when they are done.",
    );
    // Closed, so the browser stops sending the body
    const early = await refuseEarly(slow.port);
    assert.equal(early.status, 409);
    assert.match(early.body, /^Files are being added\./);
    assert.equal(early.headers.connection, "close");
    for (let i = 0; i < 5; i++)
      assert.deepEqual(await postMegabytes(slow.port), {
        status: 409,
        text: "Files are being added. Add these when they are done.",
      });
    assert.deepEqual(uploadFolders(slow.tmp), folders);
    const state = await (
      await fetch(`http://127.0.0.1:${slow.port}/api/sync`)
    ).json();
    assert.deepEqual(state, { running: true, kind: "upload" });
    await reader.cancel();
    const exited = new Promise((resolve) => slow.process.on("exit", resolve));
    slow.process.kill();
    await exited;
    assert.ok(runFolder);
    for (let tries = 0; tries < 50 && isRunning(runFolder); tries++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
      isRunning(runFolder),
      false,
      "the run is stopped with the server",
    );
    assert.deepEqual(uploadFolders(slow.tmp), before);
  } finally {
    await stopServer(slow.process);
    rmSync(slowDir, { recursive: true, force: true });
  }
});

/** Posts a few MB, in one piece or as a chunked stream, and returns the answer */
async function postMegabytes(serverPort: number, chunked = false) {
  const data = new Uint8Array(4 * 1024 * 1024);
  const body = chunked
    ? new ReadableStream({
        start(controller) {
          for (let at = 0; at < data.length; at += 64 * 1024)
            controller.enqueue(data.subarray(at, at + 64 * 1024));
          controller.close();
        },
      })
    : data;
  const res = await fetch(`http://127.0.0.1:${serverPort}/api/upload`, {
    method: "POST",
    headers: {
      Origin: `http://127.0.0.1:${serverPort}`,
      "Content-Type": "multipart/form-data; boundary=x",
    },
    body,
    duplex: "half",
  } as RequestInit);
  return { status: res.status, text: await res.text() };
}

/** An upload that says it is 100 MB but sends a few bytes, so only an answer before the body can arrive */
const refuseEarly = (serverPort: number) =>
  callOn(
    serverPort,
    "POST",
    "/api/upload",
    {
      Origin: `http://127.0.0.1:${serverPort}`,
      "Content-Type": "multipart/form-data; boundary=x",
      "Content-Length": String(100 * 1024 * 1024),
    },
    "tiny",
  );

test("refuses an upload while the plan is being updated", async () => {
  const slowDir = mkdtempSync(join(tmpdir(), "pacenote-serve-slow-"));
  const slow = await startServer(slowDir, SLOW_CLAUDE);
  try {
    const plan = await fetch(
      `http://127.0.0.1:${slow.port}/api/sync?only=plan`,
      { method: "POST", headers: { Origin: `http://127.0.0.1:${slow.port}` } },
    );
    assert.equal(plan.headers.get("X-Pacenote-Run"), "plan");
    const reader = plan.body!.getReader();
    await waitForPlan(reader);
    const res = await refuseEarly(slow.port);
    assert.equal(res.status, 409);
    assert.equal(res.headers.connection, "close");
    assert.equal(
      res.body,
      "The plan is being updated. Add the files when it is done.",
    );
    await reader.cancel();
  } finally {
    await stopServer(slow.process);
    rmSync(slowDir, { recursive: true, force: true });
  }
});

/** Whether a process was started with this upload folder in its arguments */
const isRunning = (folder: string) =>
  spawnSync("ps", ["-axo", "command"], { encoding: "utf8" }).stdout.includes(
    folder,
  );

for (const signal of ["SIGKILL", "SIGHUP"] as const)
  test(`stops the run when the server gets ${signal}`, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "pacenote-serve-stop-"));
    const slow = await startServer(dataDir, SLOW_CLAUDE);
    const before = uploadFolders(slow.tmp);
    try {
      const res = await postUpload(
        slow.port,
        uploadForm([["run.fit", runFit()]]),
      );
      const reader = res.body!.getReader();
      await waitForPlan(reader);
      const [runFolder] = [...uploadFolders(slow.tmp)].filter(
        (f) => !before.has(f),
      );
      assert.ok(runFolder);
      assert.ok(isRunning(slow.bin), "the fake claude is running");
      const exited = new Promise((resolve) => slow.process.on("exit", resolve));
      slow.process.kill(signal);
      await exited;
      for (
        let tries = 0;
        tries < 50 && (isRunning(runFolder) || isRunning(slow.bin));
        tries++
      )
        await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(isRunning(runFolder), false, "the run is stopped");
      assert.equal(isRunning(slow.bin), false, "claude is stopped");
      assert.deepEqual(uploadFolders(slow.tmp), before);
    } finally {
      await stopServer(slow.process);
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

test("refuses a chunked body over the cap", async () => {
  const smallDir = mkdtempSync(join(tmpdir(), "pacenote-serve-small-"));
  const small = await startServer(smallDir, undefined, {
    PACENOTE_MAX_UPLOAD_BYTES: "1000",
  });
  try {
    const folders = uploadFolders(small.tmp);
    const chunk = new Uint8Array(400);
    let sent = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (sent++ < 5) controller.enqueue(chunk);
        else controller.close();
      },
    });
    const res = await fetch(`http://127.0.0.1:${small.port}/api/upload`, {
      method: "POST",
      headers: {
        Origin: `http://127.0.0.1:${small.port}`,
        "Content-Type": "multipart/form-data; boundary=x",
      },
      body,
      duplex: "half",
    } as RequestInit);
    assert.equal(res.status, 413);
    assert.match(await res.text(), /larger than 1000 bytes/);
    // Sent reliably while the browser is still sending the body
    for (const chunked of [false, true, false, true, false, true])
      assert.match(
        (await postMegabytes(small.port, chunked)).text,
        /larger than 1000 bytes/,
      );
    assert.deepEqual(uploadFolders(small.tmp), folders);
  } finally {
    await stopServer(small.process);
    rmSync(smallDir, { recursive: true, force: true });
  }
});

test("shows a file name that is only a folder as a number", async () => {
  const res = await postUpload(
    up.port,
    uploadForm([["folder/", new Uint8Array(1)]]),
  );
  const last = (await events(res)).at(-1);
  assert.match(String(last?.text), /file 1 \(not a \.fit or \.zip file\)/);
});

test("refuses more than 200 MB", async () => {
  const folders = uploadFolders(up.tmp);
  const res = await callOn(
    up.port,
    "POST",
    "/api/upload",
    {
      Origin: `http://127.0.0.1:${up.port}`,
      "Content-Type": "multipart/form-data; boundary=x",
      "Content-Length": String(200 * 1024 * 1024 + 1),
    },
    "tiny",
  ).catch(() => null);
  assert.equal(res?.status, 413);
  assert.match(res?.body ?? "", /larger than 200 MB/);
  assert.deepEqual(uploadFolders(up.tmp), folders);
});

test("stores a file under a number, whatever its name", async () => {
  const before = readFileSync(join(upDir, "index.json"), "utf8");
  const files = readdirSync(upDir).sort();
  const res = await postUpload(
    up.port,
    uploadForm([["../../index.json", new TextEncoder().encode("{}")]]),
  );
  const last = (await events(res)).at(-1);
  assert.equal(last?.type, "done");
  assert.match(String(last?.text), /index\.json \(not a \.fit or \.zip file\)/);
  assert.doesNotMatch(String(last?.text), /\.\.\//);
  assert.equal(readFileSync(join(upDir, "index.json"), "utf8"), before);
  assert.deepEqual(readdirSync(upDir).sort(), files);
});

test("removes the upload folder when the run ends", async () => {
  const folders = uploadFolders(up.tmp);
  await (
    await postUpload(up.port, uploadForm([["a.txt", new Uint8Array(1)]]))
  ).text();
  assert.deepEqual(uploadFolders(up.tmp), folders);
});

test("GET /api/sync says which run is going", async () => {
  const res = await callOn(up.port, "GET", "/api/sync");
  assert.deepEqual(JSON.parse(res.body), { running: false, kind: null });
});

test("a join with nothing running answers 204 and starts nothing", async () => {
  const res = await callOn(up.port, "POST", "/api/sync?join=1", {
    Origin: `http://127.0.0.1:${up.port}`,
  });
  assert.equal(res.status, 204);
  const status = await callOn(up.port, "GET", "/api/sync");
  assert.deepEqual(JSON.parse(status.body), { running: false, kind: null });
});

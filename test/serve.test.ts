import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const SERVE = join(ROOT, "server", "serve.ts");

let dir = "";
let port: number;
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
function call(
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, method, path, headers },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: text }),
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

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "pacenote-serve-"));
  mkdirSync(join(dir, "fit"));
  writeFileSync(join(dir, "index.json"), "{}");
  writeFileSync(join(dir, "fit", "1.fit"), "fit");
  port = await freePort();
  const env: NodeJS.ProcessEnv = { ...process.env, PACENOTE_DATA_DIR: dir };
  delete env.GARMIN_API_KEY;
  server = spawn(process.execPath, [SERVE, "--port", String(port)], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  server.stderr?.setEncoding("utf8");
  server.stderr?.on("data", (chunk) => (stderr += chunk));
  let exited = false;
  server.on("exit", () => (exited = true));
  for (let tries = 0; ; tries++) {
    if (exited)
      throw new Error(`The server stopped before it answered:\n${stderr}`);
    if (tries > 100) throw new Error("The server did not start");
    try {
      if ((await call("GET", "/api/sync")).status === 200) break;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
});

after(() => {
  server?.kill();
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

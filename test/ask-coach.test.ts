import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { askCoach, coachName } from "../server/ask-coach.ts";
import { CoachError } from "../server/coach-error.ts";
import { readSettings } from "../server/settings.ts";

const OK = join(import.meta.dirname, "fixtures", "fake-claude-ok.ts");
const SCHEMA = { type: "object" };

let dir: string;
let server: Server;
let address: string;
let seen: { path: string; headers: IncomingHttpHeaders; body: any }[];

before(async () => {
  chmodSync(OK, 0o755);
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      seen.push({
        path: req.url ?? "",
        headers: req.headers,
        body: JSON.parse(raw),
      });
      res.writeHead(200, { "content-type": "application/json" });
      const text = '{"ok":true}';
      res.end(
        JSON.stringify(
          req.url === "/v1/messages"
            ? { stop_reason: "end_turn", content: [{ type: "text", text }] }
            : req.url === "/responses"
              ? {
                  status: "completed",
                  output: [
                    {
                      type: "message",
                      content: [{ type: "output_text", text }],
                    },
                  ],
                }
              : {
                  choices: [
                    { finish_reason: "stop", message: { content: text } },
                  ],
                },
        ),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ask-coach-test-"));
  seen = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function settings(coach: object) {
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({ version: 1, garmin: { apiKey: null }, coach }),
  );
}

const ask = (o: Partial<Parameters<typeof askCoach>[0]> = {}) =>
  askCoach({
    out: dir,
    systemPrompt: "system",
    prompt: "user",
    schema: SCHEMA,
    timeoutMs: 5000,
    addresses: { anthropic: address, openai: address },
    ...o,
  });

test("uses Claude Code when the settings say so", async () => {
  settings({ provider: "claude-code" });
  const out = (await ask({ bin: OK })) as { stdin: string };
  assert.match(out.stdin, /user/);
  assert.equal(seen.length, 0);
});

test("uses the Anthropic key and default model from the settings", async () => {
  settings({ provider: "anthropic", anthropic: { apiKey: "sk-ant-1234" } });
  assert.deepEqual(await ask(), { ok: true });
  assert.equal(seen[0].path, "/v1/messages");
  assert.equal(seen[0].body.model, "claude-opus-5-5");
});

test("uses the chosen model", async () => {
  settings({
    provider: "openai",
    openai: { apiKey: "sk-5678", model: "gpt-6.2-sol" },
  });
  await ask();
  assert.equal(seen[0].path, "/responses");
  assert.equal(seen[0].body.model, "gpt-6.2-sol");
});

test("asks for a missing key", async () => {
  settings({ provider: "anthropic" });
  await assert.rejects(
    ask(),
    (e) =>
      e instanceof CoachError &&
      /Add your Anthropic key in Settings/.test(e.message),
  );
  settings({ provider: "openai" });
  await assert.rejects(ask(), /Add your OpenAI key in Settings/);
});

test("asks for a missing address or model", async () => {
  settings({ provider: "compatible", compatible: { model: "llama3" } });
  await assert.rejects(ask(), /Add the address of your coach in Settings/);
  settings({ provider: "compatible", compatible: { address } });
  await assert.rejects(ask(), /Add the model of your coach in Settings/);
});

test("reads the settings on every call", async () => {
  settings({ provider: "compatible", compatible: { address, model: "m" } });
  await ask();
  settings({ provider: "anthropic", anthropic: { apiKey: "sk-ant-1234" } });
  await ask();
  assert.deepEqual(
    seen.map((s) => s.path),
    ["/chat/completions", "/v1/messages"],
  );
});

test("compatible without a key sends no authorization header", async () => {
  settings({ provider: "compatible", compatible: { address, model: "m" } });
  assert.deepEqual(await ask(), { ok: true });
  assert.equal(seen[0].headers.authorization, undefined);
});

test("passes what through to the error", async () => {
  settings({ provider: "compatible", compatible: { address, model: "m" } });
  const normal = server.listeners("request");
  server.removeAllListeners("request");
  server.on("request", (_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("nope");
  });
  try {
    await assert.rejects(
      ask({ what: "test answer" }),
      /returned no test answer/,
    );
  } finally {
    server.removeAllListeners("request");
    for (const listener of normal) server.on("request", listener as never);
  }
});

test("names the coach", () => {
  const name = (coach: object) => {
    settings(coach);
    return coachName(readSettings(dir).coach);
  };
  assert.equal(name({ provider: "claude-code" }), "Claude Code");
  assert.equal(name({ provider: "anthropic" }), "Anthropic");
  assert.equal(
    name({ provider: "compatible", compatible: { address } }),
    `The coach at ${new URL(address).host}`,
  );
});

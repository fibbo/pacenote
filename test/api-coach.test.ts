import assert from "node:assert/strict";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import {
  type ApiCall,
  type ApiProvider,
  apiName,
  askApi,
} from "../server/api-coach.ts";
import { CoachError } from "../server/coach-error.ts";

const KEY = "sk-secret-1234567890abcdef";
const SCHEMA = { type: "object", properties: { ok: { type: "boolean" } } };

type Seen = {
  path: string;
  headers: IncomingHttpHeaders;
  body: any;
};
let seen: Seen;
let handler: (req: IncomingMessage, res: ServerResponse) => void;
let server: Server;
let address: string;

before(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      seen = {
        path: req.url ?? "",
        headers: req.headers,
        body: raw ? JSON.parse(raw) : null,
      };
      handler(req, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.closeAllConnections();
  server.close();
});

function reply(status: number, body: unknown) {
  handler = (_req, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
}

function call(provider: ApiProvider, o: Partial<ApiCall> = {}): ApiCall {
  return {
    provider,
    key: provider === "compatible" ? null : KEY,
    model: "some-model",
    address,
    systemPrompt: "system text",
    prompt: "user text",
    schema: SCHEMA,
    timeoutMs: 5000,
    what: "plan",
    ...o,
  };
}

const anthropicOk = (text = '{"ok":true}', stop_reason = "end_turn") => ({
  stop_reason,
  content: [{ type: "text", text }],
});
const openaiOk = (text = '{"ok":true}') => ({
  status: "completed",
  output: [
    {
      type: "message",
      content: [{ type: "output_text", text }],
    },
  ],
});
const compatibleOk = (content = '{"ok":true}') => ({
  choices: [{ finish_reason: "stop", message: { content } }],
});

test("anthropic: sends the schema and returns the parsed answer", async () => {
  reply(200, anthropicOk());
  const out = await askApi(call("anthropic", { model: "claude-opus-5-5" }));
  assert.deepEqual(out, { ok: true });
  assert.equal(seen.path, "/v1/messages");
  assert.equal(seen.headers["x-api-key"], KEY);
  assert.equal(seen.headers["anthropic-version"], "2026-10-21");
  assert.equal(
    seen.headers["anthropic-beta"],
    "server-side-fallback-2026-07-01",
  );
  assert.deepEqual(seen.body.output_config.format, {
    type: "json_schema",
    schema: SCHEMA,
  });
  assert.equal(seen.body.output_config.effort, "high");
  assert.equal(seen.body.fallbacks, "default");
  assert.equal(seen.body.system, "system text");
  assert.equal(seen.body.max_tokens, 32000);
  assert.deepEqual(seen.body.messages, [
    { role: "user", content: "user text" },
  ]);
});

test("anthropic: uses the last text block", async () => {
  reply(200, {
    stop_reason: "end_turn",
    content: [
      { type: "text", text: '{"ok":false}' },
      { type: "text", text: '{"ok":true}' },
    ],
  });
  assert.deepEqual(await askApi(call("anthropic")), { ok: true });
});

test("anthropic: no fallbacks for a model that does not take them", async () => {
  reply(200, anthropicOk());
  await askApi(call("anthropic", { model: "claude-haiku-5-5" }));
  assert.ok(!("fallbacks" in seen.body));
  assert.equal(seen.headers["anthropic-beta"], undefined);
});

test("openai: sends a strict schema and reads output_text", async () => {
  reply(200, openaiOk());
  const out = await askApi(call("openai"));
  assert.deepEqual(out, { ok: true });
  assert.equal(seen.path, "/responses");
  assert.equal(seen.headers.authorization, `Bearer ${KEY}`);
  assert.equal(seen.body.instructions, "system text");
  assert.equal(seen.body.input, "user text");
  assert.equal(seen.body.max_output_tokens, 32000);
  assert.deepEqual(seen.body.text.format, {
    type: "json_schema",
    name: "answer",
    schema: SCHEMA,
    strict: true,
  });
});

test("compatible: sends no authorization without a key", async () => {
  reply(200, compatibleOk());
  await askApi(call("compatible"));
  assert.equal(seen.path, "/chat/completions");
  assert.equal(seen.headers.authorization, undefined);
  assert.deepEqual(seen.body.messages, [
    { role: "system", content: "system text" },
    { role: "user", content: "user text" },
  ]);
  assert.deepEqual(seen.body.response_format, {
    type: "json_schema",
    json_schema: { name: "answer", schema: SCHEMA, strict: true },
  });
});

test("compatible: sends the key when there is one", async () => {
  reply(200, compatibleOk());
  await askApi(call("compatible", { key: KEY }));
  assert.equal(seen.headers.authorization, `Bearer ${KEY}`);
});

test("compatible: reads choices[0].message.content", async () => {
  reply(200, compatibleOk('{"ok":true}'));
  assert.deepEqual(await askApi(call("compatible")), { ok: true });
});

test("a refused key gives a fixed message without the key", async () => {
  reply(401, { error: { message: `Incorrect API key provided: ${KEY}` } });
  await assert.rejects(
    askApi(call("openai")),
    (e) =>
      e instanceof CoachError &&
      e.message === "OpenAI refused the key. Check it in Settings." &&
      !e.message.includes(KEY.slice(-6)),
  );
  reply(401, {});
  await assert.rejects(askApi(call("anthropic")), {
    message: "Anthropic refused the key. Check it in Settings.",
  });
});

test("a 401 or 403 without a key says a key is needed", async () => {
  for (const status of [401, 403]) {
    reply(status, {});
    await assert.rejects(askApi(call("compatible")), {
      message: `The coach at ${new URL(address).host} needs a key. Add it in Settings.`,
    });
  }
});

test("a 403 with a key shows the detail, unless it mentions the key", async () => {
  reply(403, { error: { message: "No access to this model" } });
  await assert.rejects(askApi(call("anthropic")), {
    message:
      "Anthropic refused the request: No access to this model. Check the key and its access in Settings.",
  });
  reply(403, { error: { message: `Key ${KEY} may not do this` } });
  await assert.rejects(
    askApi(call("anthropic")),
    (e) =>
      e instanceof CoachError &&
      !e.message.includes(KEY) &&
      e.message.startsWith("Anthropic refused the request: "),
  );
});

test("a 404 without a message hints at /v1, only for the other address", async () => {
  handler = (_req, res) => {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("404 page not found");
  };
  await assert.rejects(askApi(call("compatible")), (e) =>
    /^The coach at \S+ answered HTTP 404: .+\. Check that the address ends in \/v1\.$/.test(
      (e as Error).message,
    ),
  );
  await assert.rejects(askApi(call("openai")), {
    message: /^OpenAI answered HTTP 404: [^.]*$/,
  });
});

test("an empty detail falls back to the status", async () => {
  handler = (_req, res) => {
    res.writeHead(403, "");
    res.end("");
  };
  await assert.rejects(askApi(call("anthropic")), {
    message:
      "Anthropic refused the request: HTTP 403. Check the key and its access in Settings.",
  });
});

test("anthropic: effort is only sent to models that take it", async () => {
  reply(200, anthropicOk());
  await askApi(call("anthropic", { model: "claude-haiku-5-5" }));
  assert.equal(seen.body.output_config.effort, "high");
  await askApi(call("anthropic", { model: "some-other-model" }));
  assert.ok(!("effort" in seen.body.output_config));
});

function answerAfter(statuses: number[], headers: Record<string, string>) {
  let n = 0;
  handler = (_req, res) => {
    const status = statuses[Math.min(n++, statuses.length - 1)];
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(status === 200 ? anthropicOk() : {}));
  };
  return () => n;
}

test("a 429 is retried once after the retry-after wait", async () => {
  const count = answerAfter([429, 200], { "retry-after": "0" });
  assert.deepEqual(await askApi(call("anthropic")), { ok: true });
  assert.equal(count(), 2);
});

test("a second 429 gives the normal error", async () => {
  const count = answerAfter([429], { "retry-after": "0" });
  await assert.rejects(askApi(call("anthropic")), {
    message: /^Anthropic answered HTTP 429/,
  });
  assert.equal(count(), 2);
});

test("no retry when the wait does not fit in the timeout", async () => {
  const count = answerAfter([429, 200], { "retry-after": "30" });
  await assert.rejects(askApi(call("anthropic", { timeoutMs: 5000 })), {
    message: /^Anthropic answered HTTP 429/,
  });
  assert.equal(count(), 1);
});

test("an HTTP error drops a message that contains the key", async () => {
  reply(400, { error: { message: `Bad request for ${KEY}` } });
  await assert.rejects(
    askApi(call("openai")),
    (e) =>
      e instanceof CoachError &&
      e.message === "OpenAI answered HTTP 400: Bad Request" &&
      !e.message.includes(KEY),
  );
});

test("an HTTP error without a message shows the status text", async () => {
  handler = (_req, res) => {
    res.writeHead(500, "Server Broke");
    res.end("not json");
  };
  await assert.rejects(
    askApi(call("anthropic")),
    (e) =>
      e instanceof CoachError &&
      e.message === "Anthropic answered HTTP 500: Server Broke",
  );
});

test("a cut-off answer is reported, not parsed", async () => {
  const cut = "Anthropic's answer was cut off before it was complete.";
  reply(200, anthropicOk('{"ok":', "max_tokens"));
  await assert.rejects(askApi(call("anthropic")), { message: cut });
  reply(200, { ...openaiOk('{"ok":'), status: "incomplete" });
  await assert.rejects(askApi(call("openai")), {
    message: "OpenAI's answer was cut off before it was complete.",
  });
  reply(200, {
    choices: [{ finish_reason: "length", message: { content: '{"ok":' } }],
  });
  await assert.rejects(askApi(call("compatible")), {
    message: `The coach at ${new URL(address).host}'s answer was cut off before it was complete.`,
  });
});

test("a refusal is reported", async () => {
  reply(200, { stop_reason: "refusal", content: [] });
  await assert.rejects(askApi(call("anthropic")), {
    message: "Anthropic declined to answer.",
  });
  reply(200, {
    status: "completed",
    output: [
      {
        type: "message",
        content: [{ type: "refusal", refusal: "No." }],
      },
    ],
  });
  await assert.rejects(askApi(call("openai")), {
    message: "OpenAI declined to answer.",
  });
  reply(200, {
    choices: [
      {
        finish_reason: "stop",
        message: { content: null, refusal: "No." },
      },
    ],
  });
  await assert.rejects(askApi(call("compatible")), {
    message: `The coach at ${new URL(address).host} declined to answer.`,
  });
});

test("an answer that is not JSON gives 'returned no'", async () => {
  reply(200, anthropicOk("Sure!"));
  await assert.rejects(askApi(call("anthropic")), {
    message: "Anthropic returned no plan.",
  });
  reply(200, { status: "completed", output: [] });
  await assert.rejects(askApi(call("openai", { what: "workout" })), {
    message: "OpenAI returned no workout.",
  });
  reply(200, { choices: [] });
  await assert.rejects(askApi(call("compatible")), /returned no plan\.$/);
});

test("a server that never answers times out", async () => {
  handler = () => {};
  await assert.rejects(
    askApi(call("compatible", { timeoutMs: 300 })),
    (e) =>
      e instanceof CoachError &&
      /^The coach at 127\.0\.0\.1:\d+ took longer than 1 second\.$/.test(
        e.message,
      ),
  );
});

test("an address nobody listens on gives 'Could not reach'", async () => {
  await assert.rejects(
    askApi(call("anthropic", { address: "http://127.0.0.1:1" })),
    (e) =>
      e instanceof CoachError && /^Could not reach Anthropic: /.test(e.message),
  );
});

test("the compatible name is built from the address host", async () => {
  reply(401, {});
  const host = new URL(address).host;
  assert.equal(apiName("compatible", address), `The coach at ${host}`);
  await assert.rejects(askApi(call("compatible", { key: "ollama" })), {
    message: `The coach at ${host} refused the key. Check it in Settings.`,
  });
});

test("a 200 answer that is not JSON gives 'returned no'", async () => {
  handler = (_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html>secret page</html>");
  };
  await assert.rejects(
    askApi(call("openai")),
    (e) => e instanceof CoachError && e.message === "OpenAI returned no plan.",
  );
});

test("error details that mention the key or its end are dropped", async () => {
  reply(400, { error: { message: `Bad key sk-proj-****${KEY.slice(-4)}` } });
  await assert.rejects(
    askApi(call("openai")),
    (e) =>
      e instanceof CoachError &&
      !e.message.includes(KEY.slice(-4)) &&
      /^OpenAI answered HTTP 400: /.test(e.message),
  );
});

test("a long error detail is cut at 300 characters", async () => {
  reply(400, { error: { message: "x".repeat(1000) } });
  await assert.rejects(
    askApi(call("anthropic")),
    (e) =>
      e instanceof CoachError &&
      e.message === `Anthropic answered HTTP 400: ${"x".repeat(300)}`,
  );
});

test("a body that never ends times out", async () => {
  handler = (_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write("{");
  };
  await assert.rejects(
    askApi(call("compatible", { timeoutMs: 300 })),
    /took longer than/,
  );
});

test("a short key only hides the whole key", async () => {
  reply(404, { error: { message: "model 'llama3' not found" } });
  await assert.rejects(askApi(call("compatible", { key: "ollama" })), {
    message: `The coach at ${new URL(address).host} answered HTTP 404: model 'llama3' not found`,
  });
  reply(400, { error: { message: "bad ollama" } });
  await assert.rejects(
    askApi(call("compatible", { key: "ollama" })),
    (e) => e instanceof CoachError && !e.message.includes("bad ollama"),
  );
});

test("an empty key keeps the detail", async () => {
  reply(400, { error: { message: "something is wrong" } });
  await assert.rejects(askApi(call("compatible", { key: "" })), {
    message: `The coach at ${new URL(address).host} answered HTTP 400: something is wrong`,
  });
});

test("the body of a 401 answer is never in the message", async () => {
  reply(401, { error: { message: "leaky detail" } });
  await assert.rejects(
    askApi(call("compatible", { key: "ollama" })),
    (e) => e instanceof CoachError && !e.message.includes("leaky"),
  );
});

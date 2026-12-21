# Coach Providers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user pick who runs the coach - Claude Code, an Anthropic key, an OpenAI key or any OpenAI-compatible address - in Settings, with a Test button, and use that choice for every plan update.

**Architecture:** The settings file gets a `coach` section.
A new `askCoach` reads it on every call and either runs Claude Code as today or calls one of three HTTP providers with `fetch` and a JSON schema.
Every answer still goes through `checkDraft`; send to watch stays on Claude Code with the Garmin MCP server.

**Tech Stack:** Node 24 running TypeScript directly (`server/`), Svelte 5 with runes (`src/`), `node --test`, `fetch`, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-14-sources-and-coach-providers-design.md` (part 3, "The coach", and the coach part of "Settings").

Built on branch `fibbo/source-neutral-data` (parts 1 and 2), in a worktree on branch `fibbo/coach-providers`.

## Global Constraints

- Never use the em dash. Simple words in UI text and comments; a comment is at most 3 sentences.
- No new npm dependencies; the providers are called with `fetch`.
- A key never reaches the page, the browser's storage, a URL, a log line, an error message or git. Not even part of it, except the last 4 characters in the settings view.
- The server reads `data/settings.json` on every use, so a change applies without a restart.
- Files loaded by `node --test` import with explicit `.ts` endings and never import `.svelte.ts`.
- Every provider answer goes through `checkDraft` and the other plan checks, as today.
- Send to watch keeps using Claude Code with the Garmin MCP server, whatever the coach provider is.
- Tests never call a real provider: fake HTTP servers on 127.0.0.1 and the existing fake `claude` scripts in `test/fixtures/`.
- Default models: Anthropic `claude-opus-5-5`, OpenAI `gpt-6.3-astra`. The other address has no default; its model must be set.

## Review Focus

1. A provider answers 401 with a body that contains the key (OpenAI does this): the message says the key was refused and contains no part of the key. Test in Task 1.
2. A provider address that accepts the connection but never answers: the call ends at its timeout with "<name> took longer than ..." and nothing keeps running. Test in Task 1.
3. An answer cut off at the token limit (`max_tokens`, `incomplete`, `length`) or a refusal: a clear message, never a JSON parse error. Tests in Task 1.
4. A settings file written by part 1, with no `coach` section: it reads as Claude Code, and saving the Garmin key keeps it that way. Test in Task 2.
5. Switching the provider and back keeps each provider's key and model; an empty key keeps the stored one. Test in Task 2.

---

## File Structure

- Create `server/coach-error.ts` - `CoachError`, the error whose message can be shown as it is.
- Create `server/api-coach.ts` - the three HTTP providers and their default models.
- Create `server/ask-coach.ts` - `askCoach`, which picks the provider from the settings.
- Modify `server/claude.ts` - `ClaudeError` extends `CoachError`; the "not found" text mentions Settings.
- Modify `server/settings.ts`, `src/data-format.ts` - the `coach` section, its view and its update.
- Modify `server/coach.ts` - uses `askCoach`.
- Modify `server/serve.ts` - `POST /api/coach/test`.
- Create `src/settings/CoachCard.svelte`, `src/settings/SecretInput.svelte`; modify `src/settings/Settings.svelte`, `src/settings/settings-data.svelte.ts`.
- Modify `src/sync.svelte.ts` (the "working on it" text), `src/coach/SessionDetail.svelte` (send to watch only with Garmin and Claude Code).
- Modify `README.md`.
- Tests: `test/api-coach.test.ts` (new), `test/ask-coach.test.ts` (new), `test/settings.test.ts`, `test/coach.test.ts`, `test/serve.test.ts`.

---

### Task 1: The HTTP providers

**Files:**

- Create: `server/coach-error.ts`, `server/api-coach.ts`
- Modify: `server/claude.ts` (`ClaudeError extends CoachError`)
- Test: `test/api-coach.test.ts`

**Interfaces:**

- Produces:
  - `class CoachError extends Error {}` in `server/coach-error.ts`.
  - In `server/api-coach.ts`:
    ```ts
    export type ApiProvider = "anthropic" | "openai" | "compatible";
    export const DEFAULT_MODELS: { anthropic: string; openai: string };
    /** "Anthropic", "OpenAI", or "The coach at <host>" for the other address */
    export function apiName(provider: ApiProvider, address: string): string;
    export interface ApiCall {
      provider: ApiProvider;
      /** null only for "compatible" without a key */
      key: string | null;
      model: string;
      /** Base address. Fixed for anthropic and openai, settable for tests. */
      address: string;
      systemPrompt: string;
      prompt: string;
      schema: object;
      timeoutMs: number;
      /** Used in "<name> returned no <what>." */
      what: string;
    }
    export function askApi(call: ApiCall): Promise<unknown>;
    export const ANTHROPIC_ADDRESS = "https://api.anthropic.com";
    export const OPENAI_ADDRESS = "https://api.openai.com/v1";
    ```

The three requests (check them against the providers' current docs if anything looks off):

- **Anthropic:** `POST <address>/v1/messages`, headers `x-api-key: <key>`, `anthropic-version: 2026-10-21`, `content-type: application/json`.
  Body: `{ model, max_tokens: 32000, system, messages: [{ role: "user", content: prompt }], output_config: { format: { type: "json_schema", schema } } }`.
  For `claude-fable-5-2`, `claude-fable-5-1`, `claude-opus-5-5`, `claude-opus-5` and `claude-sonnet-5-5` also send `fallbacks: "default"` with the header `anthropic-beta: server-side-fallback-2026-07-01`, so a declined request is retried on another model.
  The answer is the JSON text of the last `text` block; parse it only when `stop_reason` is `end_turn`.
- **OpenAI:** `POST <address>/responses`, header `authorization: Bearer <key>`.
  Body: `{ model, instructions: systemPrompt, input: prompt, max_output_tokens: 32000, text: { format: { type: "json_schema", name: "answer", schema, strict: true } } }`.
  The answer is the `text` of the `output_text` part in the `message` item of `output`; `status: "incomplete"` means cut off; a `refusal` part means declined.
- **OpenAI-compatible:** `POST <address>/chat/completions`, `authorization: Bearer <key>` only when a key is set.
  Body: `{ model, messages: [{ role: "system", content: systemPrompt }, { role: "user", content: prompt }], response_format: { type: "json_schema", json_schema: { name: "answer", schema, strict: true } } }`.
  The answer is `choices[0].message.content`; `finish_reason: "length"` means cut off; a non-empty `message.refusal` means declined.

Messages (`<name>` is "Anthropic", "OpenAI", or "The coach at <host of address>"):

| Case             | Message                                                                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 401 or 403       | `<name> refused the key. Check it in Settings.` (no body text)                                                                                                 |
| other HTTP error | `<name> answered HTTP <status>: <error message from the body, or the status text>`, with the key replaced by `••••` if it appears                              |
| network error    | `Could not reach <name>: <cause message>`                                                                                                                      |
| timeout          | `<name> took longer than <n> minutes.` (or seconds under a minute, like `describeDuration` in `claude.ts`; move that helper to `coach-error.ts` and export it) |
| refusal          | `<name> declined to answer.`                                                                                                                                   |
| cut off          | `<name>'s answer was cut off before it was complete.`                                                                                                          |
| no or bad JSON   | `<name> returned no <what>.`                                                                                                                                   |

- [ ] **Step 1: Write the failing tests** in `test/api-coach.test.ts`.
      Start one `node:http` server on 127.0.0.1 per test file whose handler each test sets, and record the request it got.

```ts
test("anthropic: sends the schema and returns the parsed answer", async () => {
  // server answers { stop_reason: "end_turn", content: [{ type: "text", text: '{"ok":true}' }] }
  const out = await askApi(call("anthropic", { model: "claude-opus-5-5" }));
  assert.deepEqual(out, { ok: true });
  assert.equal(seen.path, "/v1/messages");
  assert.equal(seen.headers["x-api-key"], KEY);
  assert.equal(seen.headers["anthropic-version"], "2026-10-21");
  assert.equal(seen.headers["anthropic-beta"], "server-side-fallback-2026-07-01");
  assert.deepEqual(seen.body.output_config.format, { type: "json_schema", schema: SCHEMA });
  assert.equal(seen.body.fallbacks, "default");
  assert.equal(seen.body.system, "system text");
});
test("anthropic: no fallbacks for a model that does not take them", ...); // model "claude-haiku-5-5": no fallbacks field, no beta header
test("openai: sends a strict schema and reads output_text", ...);           // path /responses, text.format.strict === true, Bearer header
test("compatible: sends no authorization without a key", ...);              // key null -> no authorization header; path /chat/completions
test("compatible: reads choices[0].message.content", ...);
test("a refused key gives a fixed message without the key", async () => {
  // server answers 401 with body { error: { message: `Incorrect API key provided: ${KEY}` } }
  await assert.rejects(askApi(call("openai")), (e) =>
    e instanceof CoachError &&
    e.message === "OpenAI refused the key. Check it in Settings." &&
    !e.message.includes(KEY.slice(-6)));
});
test("an HTTP error shows the provider's message without the key", ...);   // 400 whose message contains KEY -> message has "••••", not KEY
test("a cut-off answer is reported, not parsed", ...);                     // anthropic stop_reason "max_tokens"; openai status "incomplete"; compatible finish_reason "length"
test("a refusal is reported", ...);                                        // anthropic stop_reason "refusal"; openai refusal part; compatible message.refusal
test("an answer that is not JSON gives 'returned no'", ...);              // text "Sure!" -> "Anthropic returned no plan."
test("a server that never answers times out", async () => {
  // handler never responds; timeoutMs 300
  await assert.rejects(askApi(call("compatible", { timeoutMs: 300 })), /took longer than/);
});
test("an address nobody listens on gives 'Could not reach'", ...);        // address http://127.0.0.1:1
test("the compatible name is built from the address host", ...);           // "The coach at 127.0.0.1:<port> refused the key. ..."
```

- [ ] **Step 2: Run and see them fail**

Run: `node --test test/api-coach.test.ts`
Expected: FAIL, `server/api-coach.ts` does not exist.

- [ ] **Step 3: Implement `server/coach-error.ts` and `server/api-coach.ts`**, and make `ClaudeError` in `server/claude.ts` extend `CoachError` (import it; `describeDuration` moves to `coach-error.ts`).
      Use one `post(url, headers, body, name, timeoutMs, key)` helper with `AbortSignal.timeout(timeoutMs)` that turns every failure into the messages above, and one small reader per provider.
      Replace the key in any text taken from a response body before it goes into a message.

- [ ] **Step 4: Run the tests**

Run: `node --test test/api-coach.test.ts test/claude.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/coach-error.ts server/api-coach.ts server/claude.ts test/api-coach.test.ts
git commit -m "Ask Anthropic, OpenAI or an OpenAI-compatible address for structured answers"
```

---

### Task 2: The coach settings

**Files:**

- Modify: `server/settings.ts`, `src/data-format.ts`
- Test: `test/settings.test.ts`

**Interfaces:**

- Consumes: `DEFAULT_MODELS` from Task 1.
- Produces, in `src/data-format.ts`:
  ```ts
  export type CoachProvider = "claude-code" | "anthropic" | "openai" | "compatible";
  export type SecretName = "garmin.apiKey" | "coach.anthropic.apiKey" | "coach.openai.apiKey" | "coach.compatible.apiKey";
  export interface CoachView {
    provider: CoachProvider;
    /** Claude Code was found on this computer */
    claudeCode: { found: boolean };
    anthropic: { apiKey: SecretView; model: string | null; defaultModel: string };
    openai: { apiKey: SecretView; model: string | null; defaultModel: string };
    compatible: { address: string | null; apiKey: SecretView; model: string | null };
  }
  // SettingsView gets: coach: CoachView
  // SettingsUpdate gets:
  coach?: {
    provider?: CoachProvider;
    anthropic?: { apiKey?: string; model?: string };
    openai?: { apiKey?: string; model?: string };
    compatible?: { address?: string; apiKey?: string; model?: string };
  };
  ```
- Produces, in `server/settings.ts`:
  ```ts
  export interface CoachSettings {
    provider: CoachProvider;
    anthropic: { apiKey: string | null; model: string | null };
    openai: { apiKey: string | null; model: string | null };
    compatible: {
      address: string | null;
      apiKey: string | null;
      model: string | null;
    };
  }
  // Settings gets coach: CoachSettings; version stays 1.
  export function settingsView(
    settings: Settings,
    env?: NodeJS.ProcessEnv,
    claudeFound?: boolean,
  ): SettingsView;
  ```
  `serve.ts` passes `findClaude() !== null` as `claudeFound`.

Rules:

- A file without `coach` reads as `{ provider: "claude-code", all fields null }`.
- `model`: trimmed; empty means the default (null); at most 100 characters; no whitespace or control characters, else `SettingsError("The model name can't contain spaces.")`.
- `address`: trimmed; empty clears it; must parse with `new URL` and use `http:` or `https:`, else `SettingsError("The address must start with http:// or https://.")`; at most 500 characters; stored without a trailing `/`.
- Keys follow the Garmin rules (`secretFrom`), with the provider's name in the message ("The Anthropic key can't contain spaces.").
- `remove` accepts the four `SecretName`s.
- An unknown provider or field is a `SettingsError`, as today.

- [ ] **Step 1: Write the failing tests** in `test/settings.test.ts`:

```ts
test("a settings file from before the coach section reads as Claude Code", ...); // write {version:1,garmin:{apiKey:"k"}}; readSettings(...).coach.provider === "claude-code"
test("saving the Garmin key keeps the coach as it was", ...);
test("switching the provider keeps every provider's key and model", () => {
  let s = applyUpdate(defaults, { coach: { provider: "anthropic", anthropic: { apiKey: "sk-ant-1234", model: "claude-sonnet-5-5" } } });
  s = applyUpdate(s, { coach: { provider: "openai", openai: { apiKey: "sk-5678" } } });
  s = applyUpdate(s, { coach: { provider: "anthropic", anthropic: { apiKey: "" } } });
  assert.equal(s.coach.anthropic.apiKey, "sk-ant-1234");
  assert.equal(s.coach.anthropic.model, "claude-sonnet-5-5");
  assert.equal(s.coach.openai.apiKey, "sk-5678");
});
test("an empty model means the default", ...);         // model "  " -> null; view shows defaultModel "claude-opus-5-5"
test("the address is checked and kept without a trailing slash", ...); // "http://localhost:11434/v1/" -> "http://localhost:11434/v1"; "ftp://x" and "localhost:11434" throw
test("removes a coach key", ...);                       // remove ["coach.openai.apiKey"]
test("the view never shows a full coach key", ...);    // JSON.stringify(view) does not include the key; last4 matches
test("the view says whether Claude Code was found", ...); // settingsView(s, {}, false).coach.claudeCode.found === false
test("rejects an unknown provider", ...);
test("rejects a model with spaces", ...);
test("a stored coach section with a wrong type can't be read", ...); // coach.anthropic.apiKey: 5 -> UserError
```

- [ ] **Step 2: Run and see them fail**

Run: `node --test test/settings.test.ts`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement** the types, reading (with type checks that throw `unreadable`), `applyUpdate`, and `settingsView`.
      Keep one small reader per field kind (secret, model, address) so the four providers don't repeat code.

- [ ] **Step 4: Run the tests**

Run: `node --test test/settings.test.ts test/serve.test.ts && npm run check`
Expected: PASS, 0 errors.

- [ ] **Step 5: Commit**

```bash
git add server/settings.ts src/data-format.ts test/settings.test.ts
git commit -m "Keep the coach provider, its keys, models and address in the settings"
```

---

### Task 3: askCoach and the plan update

**Files:**

- Create: `server/ask-coach.ts`
- Modify: `server/coach.ts`, `server/claude.ts` (the "not found" text)
- Test: `test/ask-coach.test.ts`, `test/coach.test.ts`

**Interfaces:**

- Consumes: `askApi`, `DEFAULT_MODELS`, `ANTHROPIC_ADDRESS`, `OPENAI_ADDRESS` (Task 1); `readSettings` and `CoachSettings` (Task 2); `runClaude`, `findClaude` (`server/claude.ts`).
- Produces:
  ```ts
  export async function askCoach(o: {
    out: string;
    systemPrompt: string;
    prompt: string;
    schema: object;
    timeoutMs: number;
    what?: string; // default "plan"
    bin?: string | null; // Claude Code binary, for tests; default findClaude()
    addresses?: { anthropic?: string; openai?: string }; // for tests
  }): Promise<unknown>;
  /** "Claude Code", "Anthropic", "OpenAI" or "The coach at <host>" */
  export function coachName(coach: CoachSettings): string;
  ```

Rules:

- `claude-code`: `runClaude` exactly as today.
- `anthropic` / `openai` without a key: `CoachError("Add your Anthropic key in Settings, or pick another coach.")` (OpenAI likewise).
- `compatible` without an address: `CoachError("Add the address of your coach in Settings.")`; without a model: `CoachError("Add the model of your coach in Settings.")`.
- The "Claude Code was not found" text in `claude.ts` ends with "Install it, or pick another coach in Settings." instead of "The coach runs on Claude Code."
- `coach.ts` calls `askCoach` instead of `runClaude` and catches `CoachError` (which covers `ClaudeError`). Its header comment says the coach is the one chosen in Settings. `npm run coach` uses the same provider through it.

- [ ] **Step 1: Write the failing tests**

`test/ask-coach.test.ts` (fake HTTP server and temp `out` dirs with a written `settings.json`):

```ts
test("uses Claude Code when the settings say so", ...);       // bin = fixtures/fake-claude-ok.ts, returns its echo
test("uses the Anthropic key and default model from the settings", ...); // seen.body.model === "claude-opus-5-5"
test("uses the chosen model", ...);                              // openai model "gpt-6.2-sol"
test("asks for a missing key", ...);                             // provider anthropic, no key -> /Add your Anthropic key in Settings/
test("asks for a missing address or model", ...);
test("reads the settings on every call", ...);                   // change settings.json between two calls; second call goes to the new provider
```

`test/coach.test.ts`:

```ts
test("updates the plan with an API provider", ...); // settings: compatible at the fake server, which answers a valid plan draft; plan.json is written
test("keeps the old plan when the provider fails", ...); // fake server answers 500; result "failed", report text starts with "The coach at"
```

- [ ] **Step 2: Run and see them fail**

Run: `node --test test/ask-coach.test.ts test/coach.test.ts`
Expected: FAIL, `server/ask-coach.ts` does not exist.

- [ ] **Step 3: Implement `server/ask-coach.ts`** and switch `server/coach.ts` to it.

- [ ] **Step 4: Run all tests**

Run: `npm test && npm run check`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/ask-coach.ts server/coach.ts server/claude.ts test/ask-coach.test.ts test/coach.test.ts
git commit -m "Update the plan with the coach chosen in the settings"
```

---

### Task 4: The Test endpoint

**Files:**

- Modify: `server/serve.ts`
- Test: `test/serve.test.ts`

**Interfaces:**

- Consumes: `askCoach` (Task 3), `settingsView(..., findClaude() !== null)` (Task 2).
- Produces: `POST /api/coach/test`, same origin check as the other POSTs, no body.
  Answers 200 with `{ ok: true, ms: number }` or `{ ok: false, error: string }`; any other error is a 500 "The test could not run".
  It calls `askCoach` with `TEST_SCHEMA = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false }`, system prompt `"You check that a connection works. Answer only with the JSON asked for."`, prompt `'Answer with {"ok": true}.'`, `timeoutMs: 120_000`, `what: "answer"`.
  `GET /api/settings` now passes `findClaude() !== null` to `settingsView`.
  Update the header comment of `serve.ts`.

- [ ] **Step 1: Write the failing tests** in `test/serve.test.ts`:

```ts
test("the coach test answers with the time", ...);  // settings: compatible at a fake HTTP server started by the test that answers {"ok":true}; body.ok === true, typeof body.ms === "number"
test("the coach test reports the error", ...);      // settings: anthropic with no key; body.ok === false, body.error matches /Add your Anthropic key/
test("refuses a coach test from another site", ...); // Origin http://evil.test -> 403
```

- [ ] **Step 2: Run and see them fail**

Run: `node --test test/serve.test.ts`
Expected: FAIL with 404 or 405 for `/api/coach/test`.

- [ ] **Step 3: Implement** the route in `server/serve.ts`. Match `/api/coach/test` before `/api/coach`.

- [ ] **Step 4: Run the tests**

Run: `npm test && npm run check`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/serve.ts test/serve.test.ts
git commit -m "Add /api/coach/test to check that the coach answers"
```

---

### Task 5: The coach in the settings page

**Files:**

- Create: `src/settings/CoachCard.svelte`, `src/settings/SecretInput.svelte`
- Modify: `src/settings/Settings.svelte` (uses `SecretInput` for the Garmin key, adds `<CoachCard />` after the activities card), `src/settings/settings-data.svelte.ts` (`testCoach()`), `src/sync.svelte.ts`, `src/coach/SessionDetail.svelte`, `README.md`

**Interfaces:**

- Consumes: `CoachView`, `SettingsUpdate` (Task 2); `POST /api/coach/test` (Task 4).
- Produces:
  - `SecretInput.svelte`: props `label: string`, `placeholder: string`, `value` (bindable), `disabled`; a text input with the masking, `autocomplete="off"` and password-manager opt-outs the Garmin input has today.
  - `export async function testCoach(): Promise<{ ok: true; ms: number } | { ok: false; error: string }>` in `settings-data.svelte.ts`.
  - `export function coachLabel(coach: CoachView): string` in `src/settings/coach-label.ts` (plain TS, no runes) returning "Claude Code", "Anthropic", "OpenAI" or "Your coach".

The card, in the app's existing card style:

```
Coach
  Who runs it   (•) Claude Code, logged in on this computer      [found | not found on this computer]
                ( ) Anthropic API key
                ( ) OpenAI API key
                ( ) Other address (Ollama, LM Studio, OpenRouter, ...)
  Address       [http://localhost:11434/v1]          (only for the other address)
  Key           [••••]  [Remove]                      (not for Claude Code; optional for the other address)
  Model         [placeholder: the default model]      (not for Claude Code; required for the other address)
  [Save]  [Test]   ✓ Answered in 4 s   |   the error in red
  Where your data goes: <one sentence for the chosen provider>
  What is sent: your activities of the last 8 weeks, your weekly running of the last year, your health values of the last 4 weeks and their averages over the last 8 weeks, your goals and notes, and the current plan.
```

- Where the data goes: Claude Code and Anthropic "send it to Anthropic"; OpenAI "sends it to OpenAI"; the other address "sends it to whatever runs at that address, which may be this computer".
- Save sends only the chosen provider's fields plus `provider`. Test is disabled while there are unsaved changes, and says "Save first" in its title.
- Test shows "Testing..." while it runs, then "✓ Answered in <s> s" or the error.
- On phones the rows stack like the Garmin row does.
- `sync.svelte.ts`: the plan "updating" text becomes `${coachLabel(settings.view.coach)} is working on it. This can take a few minutes.`, with "Claude Code" when the settings are not loaded.
- `SessionDetail.svelte`: the Send to watch button shows only when `settings.view.sources` includes `"garmin"` and `settings.view.coach.claudeCode.found`.
  Otherwise, where the button would be, a muted line says "Sending to the watch needs Garmin Connect and Claude Code on this computer."
- `README.md`: the Coach section says the coach is chosen in Settings, lists the four providers with where the data goes, and keeps the Claude Code requirement for send to watch. The Layout section lists the new files.

- [ ] **Step 1: Build the components and wire them in.** There are no unit tests for Svelte components in this project; `coachLabel` gets a test in `test/coach-label.test.ts` (four providers).

- [ ] **Step 2: Check**

Run: `npm test && npm run check && npx prettier --check . && npm run build`
Expected: all clean.

- [ ] **Step 3: Look at it** with demo data (`writeDemoData` into a temp dir, `PACENOTE_DATA_DIR=<dir> node server/serve.ts --port <free port>`), in headless Chrome at 1280 and 400 px, light and dark: each provider selected, a saved key, a test that fails, the send-to-watch line without Garmin.

- [ ] **Step 4: Commit**

```bash
git add src README.md test/coach-label.test.ts
git commit -m "Choose and test the coach in the settings page"
```

---

### Task 6: End to end (controller)

- [ ] With a copy of real data, pick Claude Code, click Test: it answers. Click Update plan: the plan updates as before.
- [ ] Pick the other address pointing at a small local fake OpenAI-compatible server (a 20-line Node script in the worktree's `.superpowers/` folder) that answers a valid plan: Update plan writes it, and the panel says "Your coach is working on it".
- [ ] A real Anthropic or OpenAI call only with the user's OK and their key typed by them in the page.

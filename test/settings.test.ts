import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { UserError } from "../server/data-dir.ts";
import {
  applyUpdate,
  garminKey,
  readSettings,
  SettingsError,
  settingsView,
  writeSettings,
  type Settings,
} from "../server/settings.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "settings-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const noCoach = (): Settings["coach"] => ({
  provider: "claude-code",
  anthropic: { apiKey: null, model: null },
  openai: { apiKey: null, model: null },
  compatible: { address: null, apiKey: null, model: null },
});

const withKey = (apiKey: string | null): Settings => ({
  version: 1,
  garmin: { apiKey },
  coach: noCoach(),
});

const mode = () => statSync(join(dir, "settings.json")).mode & 0o777;

test("a missing file reads as the defaults", () => {
  assert.deepEqual(readSettings(dir), withKey(null));
});

test("a key round-trips and the file is private", () => {
  const settings = applyUpdate(withKey(null), { garmin: { apiKey: "abc123" } });
  writeSettings(dir, settings);
  assert.deepEqual(readSettings(dir), withKey("abc123"));
  assert.equal(mode(), 0o600);
});

test("the file is private even when a world-readable .tmp was left over", () => {
  const leftover = join(dir, "settings.json.tmp");
  writeFileSync(leftover, "old");
  chmodSync(leftover, 0o644);
  writeSettings(dir, withKey("abc123"));
  assert.equal(mode(), 0o600);
});

test("a key is trimmed", () => {
  const settings = applyUpdate(withKey(null), {
    garmin: { apiKey: "  abc123def  \n" },
  });
  assert.equal(settings.garmin.apiKey, "abc123def");
});

test("an empty key keeps the stored one", () => {
  for (const apiKey of ["", "   "])
    assert.equal(
      applyUpdate(withKey("old-key-1234"), { garmin: { apiKey } }).garmin
        .apiKey,
      "old-key-1234",
    );
});

test("remove clears the key", () => {
  const settings = applyUpdate(withKey("old-key-1234"), {
    remove: ["garmin.apiKey"],
  });
  assert.equal(settings.garmin.apiKey, null);
});

test("applyUpdate does not change its input", () => {
  const before = withKey("old-key-1234");
  applyUpdate(before, { remove: ["garmin.apiKey"] });
  assert.equal(before.garmin.apiKey, "old-key-1234");
});

test("a bad update is refused", () => {
  const bad = [
    { garmin: { apiKey: "ab cd" } },
    { garmin: { apiKey: "a".repeat(201) } },
    { garmin: { apiKey: 5 } },
    { other: 1 },
    { remove: ["x"] },
    null,
    [],
  ];
  for (const update of bad)
    assert.throws(
      () => applyUpdate(withKey(null), update),
      SettingsError,
      JSON.stringify(update),
    );
});

test("the view shows the last 4 characters and nothing more", () => {
  const view = settingsView(withKey("abcdefgh3fa1"), {});
  assert.deepEqual(view.garmin, {
    apiKey: { set: true, last4: "3fa1" },
    fromEnv: false,
  });
  assert.deepEqual(view.sources, ["garmin"]);
  assert.ok(!JSON.stringify(view).includes("abcdefgh"));
});

test("the view reports the key from the environment", () => {
  const env = { GARMIN_API_KEY: "envkey" };
  const view = settingsView(withKey(null), env);
  assert.deepEqual(view.garmin, { apiKey: { set: false }, fromEnv: true });
  assert.deepEqual(view.sources, ["garmin"]);
  assert.deepEqual(settingsView(withKey(null), {}).sources, []);
});

test("the settings key wins over the environment key", () => {
  const env = { GARMIN_API_KEY: " envkey " };
  writeSettings(dir, withKey("stored"));
  assert.equal(garminKey(dir, env), "stored");
  writeSettings(dir, withKey(null));
  assert.equal(garminKey(dir, env), "envkey");
  assert.equal(garminKey(dir, {}), null);
});

test("a settings file that can't be used is a UserError", () => {
  for (const content of [
    "{",
    '{"version": 2}',
    '{"version": 1, "garmin": {"apiKey": 5}}',
  ]) {
    writeFileSync(join(dir, "settings.json"), content);
    assert.throws(
      () => readSettings(dir),
      (error) =>
        error instanceof UserError &&
        /settings\.json can't be read/.test(error.message),
      content,
    );
  }
});

test("an empty key in the file counts as unset", () => {
  writeFileSync(
    join(dir, "settings.json"),
    '{"version": 1, "garmin": {"apiKey": " "}}',
  );
  assert.equal(readSettings(dir).garmin.apiKey, null);
  assert.equal(garminKey(dir, { GARMIN_API_KEY: "envkey" }), "envkey");
});

test("a file without a key reads as no key", () => {
  for (const content of ['{"version": 1}', '{"version": 1, "garmin": {}}']) {
    writeFileSync(join(dir, "settings.json"), content);
    assert.deepEqual(readSettings(dir), withKey(null));
  }
});

test("the error for a cut-off file does not quote the key", () => {
  writeFileSync(
    join(dir, "settings.json"),
    '{"version":1,"garmin":{"apiKey":"secretkey12',
  );
  assert.throws(
    () => readSettings(dir),
    (error) => error instanceof UserError && !/secretkey/.test(error.message),
  );
});

const coachUpdate = (settings: Settings, coach: unknown) =>
  applyUpdate(settings, { coach });

test("a settings file from before the coach section reads as Claude Code", () => {
  writeFileSync(
    join(dir, "settings.json"),
    '{"version": 1, "garmin": {"apiKey": "k"}}',
  );
  assert.deepEqual(readSettings(dir).coach, noCoach());
});

test("saving the Garmin key keeps the coach as it was", () => {
  const coach = coachUpdate(withKey(null), {
    provider: "openai",
    openai: { apiKey: "sk-5678", model: "gpt-x" },
  });
  const saved = applyUpdate(coach, { garmin: { apiKey: "abc123" } });
  assert.deepEqual(saved.coach, coach.coach);
  writeSettings(dir, saved);
  assert.deepEqual(readSettings(dir), saved);
});

test("switching the provider keeps every provider's key and model", () => {
  let s = coachUpdate(withKey(null), {
    provider: "anthropic",
    anthropic: { apiKey: "sk-ant-1234", model: "claude-sonnet-5-5" },
  });
  s = coachUpdate(s, { provider: "openai", openai: { apiKey: "sk-5678" } });
  s = coachUpdate(s, { provider: "anthropic", anthropic: { apiKey: "" } });
  assert.equal(s.coach.provider, "anthropic");
  assert.equal(s.coach.anthropic.apiKey, "sk-ant-1234");
  assert.equal(s.coach.anthropic.model, "claude-sonnet-5-5");
  assert.equal(s.coach.openai.apiKey, "sk-5678");
});

test("an empty model means the default", () => {
  let s = coachUpdate(withKey(null), { anthropic: { model: "m1" } });
  assert.equal(s.coach.anthropic.model, "m1");
  s = coachUpdate(s, { anthropic: { model: "  " } });
  assert.equal(s.coach.anthropic.model, null);
  const view = settingsView(s, {}, false).coach;
  assert.equal(view.anthropic.defaultModel, "claude-opus-5-5");
  assert.equal(view.openai.defaultModel, "gpt-6.3-astra");
});

test("the address is checked and kept without a trailing slash", () => {
  const s = coachUpdate(withKey(null), {
    compatible: { address: " http://localhost:11434/v1/ " },
  });
  assert.equal(s.coach.compatible.address, "http://localhost:11434/v1");
  assert.equal(
    coachUpdate(s, { compatible: { address: "" } }).coach.compatible.address,
    null,
  );
  for (const address of ["ftp://x", "localhost:11434", "x".repeat(501)])
    assert.throws(
      () => coachUpdate(s, { compatible: { address } }),
      SettingsError,
      address,
    );
});

test("removes a coach key", () => {
  let s = coachUpdate(withKey(null), {
    openai: { apiKey: "sk-5678" },
    anthropic: { apiKey: "sk-ant-1234" },
  });
  s = applyUpdate(s, { remove: ["coach.openai.apiKey"] });
  assert.equal(s.coach.openai.apiKey, null);
  assert.equal(s.coach.anthropic.apiKey, "sk-ant-1234");
});

test("the view never shows a full coach key", () => {
  const s = coachUpdate(withKey(null), {
    anthropic: { apiKey: "sk-ant-secret-wxyz" },
    compatible: {
      address: "http://localhost:1/v1",
      apiKey: "local-secret-9876",
    },
  });
  const view = settingsView(s, {}, true);
  assert.deepEqual(view.coach.anthropic.apiKey, { set: true, last4: "wxyz" });
  assert.deepEqual(view.coach.compatible.apiKey, { set: true, last4: "9876" });
  assert.deepEqual(view.coach.openai.apiKey, { set: false });
  assert.ok(!JSON.stringify(view).includes("secret"));
});

test("the view says whether Claude Code was found", () => {
  assert.equal(
    settingsView(withKey(null), {}, false).coach.claudeCode.found,
    false,
  );
  assert.equal(
    settingsView(withKey(null), {}, true).coach.claudeCode.found,
    true,
  );
  assert.equal(settingsView(withKey(null), {}).coach.claudeCode.found, false);
});

test("rejects an unknown provider", () => {
  for (const provider of ["gemini", 5, null])
    assert.throws(
      () => coachUpdate(withKey(null), { provider }),
      SettingsError,
    );
});

test("rejects a bad coach update", () => {
  const bad = [
    { other: 1 },
    { anthropic: { other: 1 } },
    { openai: { address: "http://x" } },
    { anthropic: { model: "has space" } },
    { anthropic: { model: "m".repeat(101) } },
    { anthropic: { model: 5 } },
    { openai: { apiKey: "a b" } },
    { openai: "key" },
    "openai",
  ];
  for (const coach of bad)
    assert.throws(
      () => coachUpdate(withKey(null), coach),
      SettingsError,
      JSON.stringify(coach),
    );
});

test("a key error names the provider", () => {
  assert.throws(
    () => coachUpdate(withKey(null), { anthropic: { apiKey: "a b" } }),
    { message: "The Anthropic key can't contain spaces." },
  );
});

test("a key with an invisible character is refused without echoing it", () => {
  const key = "sk-abc\u200bdef";
  assert.throws(
    () => coachUpdate(withKey(null), { anthropic: { apiKey: key } }),
    (e) =>
      e instanceof SettingsError &&
      e.message ===
        "The Anthropic key has a character that can't be in a key. Paste it again." &&
      !e.message.includes("sk-abc"),
  );
});

test("a stored coach section with a wrong type can't be read", () => {
  for (const coach of [
    { anthropic: { apiKey: 5 } },
    { provider: "gemini" },
    { compatible: { address: 5 } },
    { openai: { model: [] } },
    "claude-code",
  ]) {
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({ version: 1, garmin: {}, coach }),
    );
    assert.throws(() => readSettings(dir), UserError, JSON.stringify(coach));
  }
});

test("removes each coach key", () => {
  const all = coachUpdate(withKey(null), {
    anthropic: { apiKey: "sk-ant-1234" },
    openai: { apiKey: "sk-5678" },
    compatible: { apiKey: "local-9876" },
  });
  for (const name of ["anthropic", "openai", "compatible"] as const) {
    const s = applyUpdate(all, { remove: [`coach.${name}.apiKey`] });
    assert.equal(s.coach[name].apiKey, null);
    for (const other of ["anthropic", "openai", "compatible"] as const)
      if (other !== name) assert.notEqual(s.coach[other].apiKey, null);
  }
});

test("a stored file with a bad model or address can't be read", () => {
  for (const coach of [
    { anthropic: { model: "has space" } },
    { openai: { model: "m".repeat(101) } },
    { compatible: { model: "a\nb" } },
    { compatible: { address: "ftp://x" } },
    { compatible: { address: "http://u:secret-pw@host/v1" } },
  ]) {
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({ version: 1, coach }),
    );
    assert.throws(
      () => readSettings(dir),
      (error) =>
        error instanceof UserError &&
        !/secret-pw|has space/.test(error.message),
      JSON.stringify(coach),
    );
  }
});

test("an address with a secret in it is refused", () => {
  for (const address of [
    "http://user:pass@host/v1",
    "http://user@host/v1",
    "http://host/v1?key=abc",
    "http://host/v1#abc",
  ])
    assert.throws(
      () => coachUpdate(withKey(null), { compatible: { address } }),
      { message: "Put the key in the Key field, not in the address." },
      address,
    );
});

test("null sections in the file read as the defaults", () => {
  writeFileSync(
    join(dir, "settings.json"),
    '{"version": 1, "garmin": null, "coach": null}',
  );
  assert.deepEqual(readSettings(dir), withKey(null));
  writeFileSync(
    join(dir, "settings.json"),
    '{"version": 1, "coach": {"anthropic": null, "compatible": null}}',
  );
  assert.deepEqual(readSettings(dir), withKey(null));
});

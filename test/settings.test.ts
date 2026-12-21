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

const withKey = (apiKey: string | null): Settings => ({
  version: 1,
  garmin: { apiKey },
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
  assert.deepEqual(view, {
    garmin: { apiKey: { set: true, last4: "3fa1" }, fromEnv: false },
    sources: ["garmin"],
  });
  assert.ok(!JSON.stringify(view).includes("abcdefgh"));
});

test("the view reports the key from the environment", () => {
  const env = { GARMIN_API_KEY: "envkey" };
  assert.deepEqual(settingsView(withKey(null), env), {
    garmin: { apiKey: { set: false }, fromEnv: true },
    sources: ["garmin"],
  });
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

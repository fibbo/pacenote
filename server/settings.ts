// The settings in data/settings.json: the keys for the activity sources.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  SecretName,
  SecretView,
  SettingsUpdate,
  SettingsView,
} from "../src/data-format.ts";
import { UserError, writeAtomically } from "./data-dir.ts";

export interface Settings {
  version: 1;
  garmin: { apiKey: string | null };
}

/** A bad update, shown to the user as it is. */
export class SettingsError extends Error {}

const MAX_SECRET_LENGTH = 200;
const SECRET_NAMES: readonly SecretName[] = ["garmin.apiKey"];

const settingsPath = (out: string) => join(out, "settings.json");

const defaults = (): Settings => ({ version: 1, garmin: { apiKey: null } });

/** The settings, or the defaults when there is no file. */
export function readSettings(out: string): Settings {
  const path = settingsPath(out);
  if (!existsSync(path)) return defaults();
  const unreadable = (reason: string) =>
    new UserError(
      `${path} can't be read (${reason}). Fix it or delete it, then add your keys again in Settings.`,
    );
  let file: { version?: unknown; garmin?: { apiKey?: unknown } } | null;
  try {
    file = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw unreadable("not valid JSON");
  }
  if (file?.version !== 1) throw unreadable("another version");
  const apiKey = file.garmin?.apiKey ?? null;
  if (apiKey !== null && typeof apiKey !== "string")
    throw unreadable("the Garmin key is not text");
  return { version: 1, garmin: { apiKey: apiKey?.trim() || null } };
}

export function writeSettings(out: string, settings: Settings) {
  writeAtomically(settingsPath(out), JSON.stringify(settings, null, 2), 0o600);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function checkKeys(value: Record<string, unknown>, allowed: string[]) {
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      throw new SettingsError(`Unknown setting: ${key}.`);
}

/** The new secret, or the stored one when `input` is empty. */
function secretFrom(input: unknown, stored: string | null) {
  if (typeof input !== "string")
    throw new SettingsError("The Garmin key must be text.");
  const secret = input.trim();
  if (!secret) return stored;
  if (secret.length > MAX_SECRET_LENGTH)
    throw new SettingsError("The Garmin key is too long.");
  if (/[\s\p{Cc}]/u.test(secret))
    throw new SettingsError("The Garmin key can't contain spaces.");
  return secret;
}

/** The settings with the update applied. `remove` runs after the new values. */
export function applyUpdate(settings: Settings, update: unknown): Settings {
  if (!isObject(update)) throw new SettingsError("Not a settings update.");
  checkKeys(update, ["garmin", "remove"]);
  const { garmin, remove } = update as SettingsUpdate;
  let apiKey = settings.garmin.apiKey;
  if (garmin !== undefined) {
    if (!isObject(garmin)) throw new SettingsError("Not a settings update.");
    checkKeys(garmin, ["apiKey"]);
    if (garmin.apiKey !== undefined) apiKey = secretFrom(garmin.apiKey, apiKey);
  }
  if (remove !== undefined) {
    if (
      !Array.isArray(remove) ||
      !remove.every((name) => SECRET_NAMES.includes(name))
    )
      throw new SettingsError("Not a settings update.");
    if (remove.includes("garmin.apiKey")) apiKey = null;
  }
  return { ...settings, garmin: { apiKey } };
}

const envGarminKey = (env: NodeJS.ProcessEnv) =>
  env.GARMIN_API_KEY?.trim() || null;

const secretView = (secret: string | null): SecretView =>
  secret ? { set: true, last4: secret.slice(-4) } : { set: false };

/** What the page may see: never a full key. */
export function settingsView(
  settings: Settings,
  env: NodeJS.ProcessEnv = process.env,
): SettingsView {
  const fromEnv = !settings.garmin.apiKey && envGarminKey(env) !== null;
  return {
    garmin: { apiKey: secretView(settings.garmin.apiKey), fromEnv },
    sources: settings.garmin.apiKey || fromEnv ? ["garmin"] : [],
  };
}

/** The Garmin key from the settings, else from GARMIN_API_KEY. */
export function garminKey(
  out: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  return readSettings(out).garmin.apiKey ?? envGarminKey(env);
}

// The settings in data/settings.json: the keys for the activity sources and the coach.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  CoachProvider,
  CoachView,
  SecretName,
  SecretView,
  SettingsUpdate,
  SettingsView,
} from "../src/data-format.ts";
import { DEFAULT_MODELS } from "./api-coach.ts";
import { UserError, writeAtomically } from "./data-dir.ts";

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

export interface Settings {
  version: 1;
  garmin: { apiKey: string | null };
  coach: CoachSettings;
}

/** A bad update, shown to the user as it is. */
export class SettingsError extends Error {}

const MAX_SECRET_LENGTH = 200;
const MAX_MODEL_LENGTH = 100;
const MAX_ADDRESS_LENGTH = 500;
const SECRET_FIELDS: Record<
  SecretName,
  (settings: Settings) => { apiKey: string | null }
> = {
  "garmin.apiKey": (settings) => settings.garmin,
  "coach.anthropic.apiKey": (settings) => settings.coach.anthropic,
  "coach.openai.apiKey": (settings) => settings.coach.openai,
  "coach.compatible.apiKey": (settings) => settings.coach.compatible,
};
const SECRET_NAMES = Object.keys(SECRET_FIELDS) as SecretName[];
const PROVIDERS: readonly CoachProvider[] = [
  "claude-code",
  "anthropic",
  "openai",
  "compatible",
];
const KEY_LABELS = {
  garmin: "Garmin",
  anthropic: "Anthropic",
  openai: "OpenAI",
  compatible: "OpenAI-compatible",
};

const settingsPath = (out: string) => join(out, "settings.json");

const defaults = (): Settings => ({
  version: 1,
  garmin: { apiKey: null },
  coach: {
    provider: "claude-code",
    anthropic: { apiKey: null, model: null },
    openai: { apiKey: null, model: null },
    compatible: { address: null, apiKey: null, model: null },
  },
});

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The settings, or the defaults when there is no file. */
export function readSettings(out: string): Settings {
  const path = settingsPath(out);
  if (!existsSync(path)) return defaults();
  const unreadable = (reason: string) =>
    new UserError(
      `${path} can't be read (${reason}). Fix it or delete it, then add your keys again in Settings.`,
    );
  const text = (value: unknown, what: string) => {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") throw unreadable(`${what} is not text`);
    return value.trim() || null;
  };
  const checked = (
    read: (input: unknown) => string | null,
    value: unknown,
    what: string,
  ) => {
    const stored = text(value, what);
    try {
      return read(stored ?? "");
    } catch (error) {
      if (error instanceof SettingsError)
        throw unreadable(`${what} is invalid`);
      throw error;
    }
  };
  const section = (value: unknown, what: string) => {
    if (value === undefined || value === null) return {};
    if (!isObject(value)) throw unreadable(`${what} is not an object`);
    return value;
  };
  let file: unknown;
  try {
    file = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw unreadable("not valid JSON");
  }
  if (!isObject(file) || file.version !== 1)
    throw unreadable("another version");
  const garmin = section(file.garmin, "the Garmin section");
  const coach = section(file.coach, "the coach section");
  const provider = coach.provider ?? "claude-code";
  if (!PROVIDERS.includes(provider as CoachProvider))
    throw unreadable("the coach provider is unknown");
  const api = (name: "anthropic" | "openai") => {
    const stored = section(coach[name], `the ${name} section`);
    return {
      apiKey: text(stored.apiKey, `the ${KEY_LABELS[name]} key`),
      model: checked(modelFrom, stored.model, `the ${name} model`),
    };
  };
  const compatible = section(coach.compatible, "the compatible section");
  return {
    version: 1,
    garmin: { apiKey: text(garmin.apiKey, "the Garmin key") },
    coach: {
      provider: provider as CoachProvider,
      anthropic: api("anthropic"),
      openai: api("openai"),
      compatible: {
        address: checked(
          addressFrom,
          compatible.address,
          "the compatible address",
        ),
        apiKey: text(compatible.apiKey, "the OpenAI-compatible key"),
        model: checked(modelFrom, compatible.model, "the compatible model"),
      },
    },
  };
}

export function writeSettings(out: string, settings: Settings) {
  writeAtomically(settingsPath(out), JSON.stringify(settings, null, 2), 0o600);
}

function checkKeys(value: Record<string, unknown>, allowed: string[]) {
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      throw new SettingsError(`Unknown setting: ${key}.`);
}

/** An object of the update, or an error when it is something else. */
function objectFrom(value: unknown, allowed: string[]) {
  if (!isObject(value)) throw new SettingsError("Not a settings update.");
  checkKeys(value, allowed);
  return value;
}

/** The new secret, or the stored one when `input` is empty. */
function secretFrom(
  input: unknown,
  stored: string | null,
  label: keyof typeof KEY_LABELS,
) {
  const name = KEY_LABELS[label];
  if (typeof input !== "string")
    throw new SettingsError(`The ${name} key must be text.`);
  const secret = input.trim();
  if (!secret) return stored;
  if (secret.length > MAX_SECRET_LENGTH)
    throw new SettingsError(`The ${name} key is too long.`);
  if (/[\s\p{Cc}]/u.test(secret))
    throw new SettingsError(`The ${name} key can't contain spaces.`);
  if (/[^\x21-\x7e]/.test(secret))
    throw new SettingsError(
      `The ${name} key has a character that can't be in a key. Paste it again.`,
    );
  return secret;
}

/** The new model name, or null for the default when `input` is empty. */
function modelFrom(input: unknown) {
  if (typeof input !== "string")
    throw new SettingsError("The model name must be text.");
  const model = input.trim();
  if (model.length > MAX_MODEL_LENGTH)
    throw new SettingsError("The model name is too long.");
  if (/[\s\p{Cc}]/u.test(model))
    throw new SettingsError("The model name can't contain spaces.");
  return model || null;
}

/** The new address without a trailing slash, or null when `input` is empty. */
function addressFrom(input: unknown) {
  const invalid = new SettingsError(
    "The address must start with http:// or https://.",
  );
  if (typeof input !== "string") throw invalid;
  const address = input.trim();
  if (!address) return null;
  if (address.length > MAX_ADDRESS_LENGTH)
    throw new SettingsError("The address is too long.");
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw invalid;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw invalid;
  if (url.username || url.password || url.search || url.hash)
    throw new SettingsError(
      "Put the key in the Key field, not in the address.",
    );
  return address.replace(/\/+$/, "");
}

function applyCoachUpdate(
  coach: CoachSettings,
  update: unknown,
): CoachSettings {
  const { provider, anthropic, openai, compatible } = objectFrom(update, [
    "provider",
    "anthropic",
    "openai",
    "compatible",
  ]) as NonNullable<SettingsUpdate["coach"]>;
  const next = structuredClone(coach);
  if (provider !== undefined) {
    if (!PROVIDERS.includes(provider))
      throw new SettingsError("Unknown coach provider.");
    next.provider = provider;
  }
  for (const [name, input] of [
    ["anthropic", anthropic],
    ["openai", openai],
  ] as const) {
    if (input === undefined) continue;
    const fields = objectFrom(input, ["apiKey", "model"]);
    if (fields.apiKey !== undefined)
      next[name].apiKey = secretFrom(fields.apiKey, next[name].apiKey, name);
    if (fields.model !== undefined) next[name].model = modelFrom(fields.model);
  }
  if (compatible !== undefined) {
    const fields = objectFrom(compatible, ["address", "apiKey", "model"]);
    if (fields.address !== undefined)
      next.compatible.address = addressFrom(fields.address);
    if (fields.apiKey !== undefined)
      next.compatible.apiKey = secretFrom(
        fields.apiKey,
        next.compatible.apiKey,
        "compatible",
      );
    if (fields.model !== undefined)
      next.compatible.model = modelFrom(fields.model);
  }
  return next;
}

/** The settings with the update applied. `remove` runs after the new values. */
export function applyUpdate(settings: Settings, update: unknown): Settings {
  const { garmin, coach, remove } = objectFrom(update, [
    "garmin",
    "coach",
    "remove",
  ]) as SettingsUpdate;
  const next = structuredClone(settings);
  if (garmin !== undefined) {
    const fields = objectFrom(garmin, ["apiKey"]);
    if (fields.apiKey !== undefined)
      next.garmin.apiKey = secretFrom(
        fields.apiKey,
        next.garmin.apiKey,
        "garmin",
      );
  }
  if (coach !== undefined) next.coach = applyCoachUpdate(next.coach, coach);
  if (remove !== undefined) {
    if (
      !Array.isArray(remove) ||
      !remove.every((name) => SECRET_NAMES.includes(name))
    )
      throw new SettingsError("Not a settings update.");
    for (const name of remove) SECRET_FIELDS[name](next).apiKey = null;
  }
  return next;
}

const envGarminKey = (env: NodeJS.ProcessEnv) =>
  env.GARMIN_API_KEY?.trim() || null;

const secretView = (secret: string | null): SecretView =>
  secret ? { set: true, last4: secret.slice(-4) } : { set: false };

function coachView(coach: CoachSettings, claudeFound: boolean): CoachView {
  const { anthropic, openai, compatible } = coach;
  return {
    provider: coach.provider,
    claudeCode: { found: claudeFound },
    anthropic: {
      apiKey: secretView(anthropic.apiKey),
      model: anthropic.model,
      defaultModel: DEFAULT_MODELS.anthropic,
    },
    openai: {
      apiKey: secretView(openai.apiKey),
      model: openai.model,
      defaultModel: DEFAULT_MODELS.openai,
    },
    compatible: {
      address: compatible.address,
      apiKey: secretView(compatible.apiKey),
      model: compatible.model,
    },
  };
}

/** What the page may see: never a full key. */
export function settingsView(
  settings: Settings,
  env: NodeJS.ProcessEnv = process.env,
  claudeFound = false,
): SettingsView {
  const fromEnv = !settings.garmin.apiKey && envGarminKey(env) !== null;
  return {
    garmin: { apiKey: secretView(settings.garmin.apiKey), fromEnv },
    coach: coachView(settings.coach, claudeFound),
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

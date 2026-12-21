// Asks Anthropic, OpenAI or an OpenAI-compatible address for an answer that follows a JSON schema.

import { CoachError, describeDuration } from "./coach-error.ts";

export type ApiProvider = "anthropic" | "openai" | "compatible";

export const DEFAULT_MODELS = {
  anthropic: "claude-opus-5-5",
  openai: "gpt-6.3-astra",
};
export const ANTHROPIC_ADDRESS = "https://api.anthropic.com";
export const OPENAI_ADDRESS = "https://api.openai.com/v1";

const ANTHROPIC_VERSION = "2026-10-21";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const FALLBACK_MODELS = [
  "claude-fable-5-2",
  "claude-fable-5-1",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-sonnet-5-5",
];
const EFFORT_MODELS = [
  ...FALLBACK_MODELS,
  "claude-haiku-5-5",
  "claude-sonnet-5",
];
const MAX_TOKENS = 32000;
const MAX_DETAIL = 300;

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

/** "Anthropic", "OpenAI", or "The coach at <host>" for the other address */
export function apiName(provider: ApiProvider, address: string): string {
  if (provider === "anthropic") return "Anthropic";
  if (provider === "openai") return "OpenAI";
  try {
    return `The coach at ${new URL(address).host}`;
  } catch {
    return "The coach at that address";
  }
}

type Json = Record<string, any>;

const RETRY_STATUSES = [429, 503, 529];
const DEFAULT_RETRY_MS = 5000;
const MAX_RETRY_MS = 20_000;

/** The wait asked for by the retry-after header in seconds, else a default. */
function retryDelay(res: Response): number {
  const seconds = Number(res.headers.get("retry-after"));
  return res.headers.get("retry-after") && Number.isFinite(seconds)
    ? Math.min(Math.max(seconds, 0) * 1000, MAX_RETRY_MS)
    : DEFAULT_RETRY_MS;
}

async function post(
  url: string,
  headers: Record<string, string>,
  body: object,
  name: string,
  timeoutMs: number,
  key: string | null,
  what: string,
  notFoundHint = "",
): Promise<Json> {
  const secret = key || null;
  const hideKey = (text: string) =>
    secret ? text.replaceAll(secret, "••••") : text;
  const mentionsKey = (text: string) =>
    secret !== null &&
    (text.includes(secret) ||
      (secret.length >= 16 && text.includes(secret.slice(-4))));
  const started = Date.now();
  try {
    let retried = false;
    for (;;) {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(
          Math.max(1, timeoutMs - (Date.now() - started)),
        ),
      });
      if (!retried && RETRY_STATUSES.includes(res.status)) {
        const wait = retryDelay(res);
        if (Date.now() - started + wait < timeoutMs) {
          retried = true;
          await res.body?.cancel();
          await new Promise((r) => setTimeout(r, wait));
          continue;
        }
      }
      if (res.status === 401 || res.status === 403) {
        if (!secret) {
          await res.body?.cancel();
          throw new CoachError(`${name} needs a key. Add it in Settings.`);
        }
        if (res.status === 401) {
          await res.body?.cancel();
          throw new CoachError(
            `${name} refused the key. Check it in Settings.`,
          );
        }
        const { text: detail } = await errorDetail(res, mentionsKey);
        throw new CoachError(
          `${name} refused the request: ${detail}. Check the key and its access in Settings.`,
        );
      }
      if (!res.ok) {
        const { text: detail, found } = await errorDetail(res, mentionsKey);
        const hint =
          res.status === 404 && notFoundHint && !found
            ? `${detail.replace(/\.$/, "")}. ${notFoundHint}`
            : detail;
        throw new CoachError(`${name} answered HTTP ${res.status}: ${hint}`);
      }
      const text = await res.text();
      try {
        return JSON.parse(text) as Json;
      } catch {
        throw new CoachError(`${name} returned no ${what}.`);
      }
    }
  } catch (e) {
    if (e instanceof CoachError) throw e;
    if (e instanceof Error && e.name === "TimeoutError")
      throw new CoachError(
        `${name} took longer than ${describeDuration(timeoutMs)}.`,
      );
    const cause = e instanceof Error ? (e.cause ?? e) : e;
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new CoachError(`Could not reach ${name}: ${hideKey(message)}`);
  }
}

/**
 * The error message of the answer, or the status text when it is missing or mentions the key.
 * `found` is true when the answer had a message of its own.
 */
async function errorDetail(
  res: Response,
  mentionsKey: (text: string) => boolean,
): Promise<{ text: string; found: boolean }> {
  const message = await res
    .json()
    .then((b) => (b as Json)?.error?.message)
    .catch(() => undefined);
  if (typeof message === "string" && message)
    return {
      text: mentionsKey(message)
        ? res.statusText || `HTTP ${res.status}`
        : message.slice(0, MAX_DETAIL),
      found: true,
    };
  return { text: res.statusText || `HTTP ${res.status}`, found: false };
}

class Declined {}
class CutOff {}

function parseAnswer(text: unknown): unknown {
  if (typeof text !== "string") return undefined;
  try {
    const value = JSON.parse(text);
    return typeof value === "object" && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

function readAnthropic(res: Json): unknown {
  if (res.stop_reason === "refusal") throw new Declined();
  if (res.stop_reason === "max_tokens") throw new CutOff();
  if (res.stop_reason !== "end_turn") return undefined;
  const blocks: Json[] = Array.isArray(res.content) ? res.content : [];
  return parseAnswer(blocks.filter((b) => b?.type === "text").at(-1)?.text);
}

function readOpenAI(res: Json): unknown {
  const output: Json[] = Array.isArray(res.output) ? res.output : [];
  const parts: Json[] = output
    .filter((item) => item?.type === "message")
    .flatMap((item) => (Array.isArray(item.content) ? item.content : []));
  if (parts.some((p) => p?.type === "refusal")) throw new Declined();
  if (res.status === "incomplete") throw new CutOff();
  return parseAnswer(parts.find((p) => p?.type === "output_text")?.text);
}

function readCompatible(res: Json): unknown {
  const choice = res.choices?.[0];
  const message = choice?.message;
  if (typeof message?.refusal === "string" && message.refusal)
    throw new Declined();
  if (choice?.finish_reason === "length") throw new CutOff();
  return parseAnswer(message?.content);
}

/** Sends one request and returns the parsed JSON answer. */
export async function askApi(call: ApiCall): Promise<unknown> {
  const { provider, key, model, address, systemPrompt, prompt, schema } = call;
  const name = apiName(provider, address);
  const send = (url: string, headers: Record<string, string>, body: object) =>
    post(
      `${address}${url}`,
      headers,
      body,
      name,
      call.timeoutMs,
      key,
      call.what,
      provider === "compatible" ? "Check that the address ends in /v1." : "",
    );

  let answer: unknown;
  try {
    if (provider === "anthropic") {
      const fallbacks = FALLBACK_MODELS.includes(model);
      answer = readAnthropic(
        await send(
          "/v1/messages",
          {
            "x-api-key": key ?? "",
            "anthropic-version": ANTHROPIC_VERSION,
            ...(fallbacks ? { "anthropic-beta": FALLBACK_BETA } : {}),
          },
          {
            model,
            max_tokens: MAX_TOKENS,
            system: systemPrompt,
            messages: [{ role: "user", content: prompt }],
            output_config: {
              ...(EFFORT_MODELS.includes(model) ? { effort: "high" } : {}),
              format: { type: "json_schema", schema },
            },
            ...(fallbacks ? { fallbacks: "default" } : {}),
          },
        ),
      );
    } else if (provider === "openai") {
      answer = readOpenAI(
        await send(
          "/responses",
          { authorization: `Bearer ${key}` },
          {
            model,
            instructions: systemPrompt,
            input: prompt,
            max_output_tokens: MAX_TOKENS,
            text: {
              format: {
                type: "json_schema",
                name: "answer",
                schema,
                strict: true,
              },
            },
          },
        ),
      );
    } else {
      answer = readCompatible(
        await send(
          "/chat/completions",
          key ? { authorization: `Bearer ${key}` } : {},
          {
            model,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: prompt },
            ],
            response_format: {
              type: "json_schema",
              json_schema: { name: "answer", schema, strict: true },
            },
          },
        ),
      );
    }
  } catch (e) {
    if (e instanceof Declined)
      throw new CoachError(`${name} declined to answer.`);
    if (e instanceof CutOff)
      throw new CoachError(
        `${name}'s answer was cut off before it was complete.`,
      );
    throw e;
  }
  if (answer === undefined)
    throw new CoachError(`${name} returned no ${call.what}.`);
  return answer;
}

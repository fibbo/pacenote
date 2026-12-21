// Asks the coach chosen in the settings: Claude Code, Anthropic, OpenAI or an OpenAI-compatible address.

import {
  ANTHROPIC_ADDRESS,
  apiName,
  askApi,
  DEFAULT_MODELS,
  OPENAI_ADDRESS,
} from "./api-coach.ts";
import { findClaude, runClaude } from "./claude.ts";
import { CoachError } from "./coach-error.ts";
import { type CoachSettings, readSettings } from "./settings.ts";

/** "Claude Code", "Anthropic", "OpenAI" or "The coach at <host>" */
export function coachName(coach: CoachSettings): string {
  if (coach.provider === "claude-code") return "Claude Code";
  return apiName(coach.provider, coach.compatible.address ?? "");
}

/** Reads the settings on every call, so a change applies without a restart. */
export async function askCoach(o: {
  out: string;
  systemPrompt: string;
  prompt: string;
  schema: object;
  timeoutMs: number;
  /** Used in "<coach> returned no <what>." */
  what?: string;
  /** Claude Code binary, for tests. Default: findClaude() */
  bin?: string | null;
  /** For tests */
  addresses?: { anthropic?: string; openai?: string };
}): Promise<unknown> {
  const { coach } = readSettings(o.out);
  const { systemPrompt, prompt, schema, timeoutMs } = o;
  const what = o.what ?? "plan";

  if (coach.provider === "claude-code")
    return runClaude({
      bin: o.bin === undefined ? findClaude() : o.bin,
      prompt,
      systemPrompt,
      schema,
      timeoutMs,
      what,
    });

  const call = { systemPrompt, prompt, schema, timeoutMs, what };
  if (coach.provider === "anthropic" || coach.provider === "openai") {
    const { apiKey, model } = coach[coach.provider];
    if (!apiKey) {
      const name = coach.provider === "anthropic" ? "Anthropic" : "OpenAI";
      throw new CoachError(
        `Add your ${name} key in Settings, or pick another coach.`,
      );
    }
    return askApi({
      ...call,
      provider: coach.provider,
      key: apiKey,
      model: model ?? DEFAULT_MODELS[coach.provider],
      address:
        coach.provider === "anthropic"
          ? (o.addresses?.anthropic ?? ANTHROPIC_ADDRESS)
          : (o.addresses?.openai ?? OPENAI_ADDRESS),
    });
  }

  const { address, apiKey, model } = coach.compatible;
  if (!address)
    throw new CoachError("Add the address of your coach in Settings.");
  if (!model) throw new CoachError("Add the model of your coach in Settings.");
  return askApi({
    ...call,
    provider: "compatible",
    key: apiKey,
    model,
    address,
  });
}

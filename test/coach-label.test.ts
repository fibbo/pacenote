import assert from "node:assert/strict";
import { test } from "node:test";
import type { CoachView } from "../src/data-format.ts";
import { coachLabel } from "../src/settings/coach-label.ts";

test("coachLabel names each provider", () => {
  const view = { provider: "claude-code" } as CoachView;
  assert.equal(coachLabel(view), "Claude Code");
  assert.equal(coachLabel({ ...view, provider: "anthropic" }), "Anthropic");
  assert.equal(coachLabel({ ...view, provider: "openai" }), "OpenAI");
  assert.equal(coachLabel({ ...view, provider: "compatible" }), "Your coach");
});

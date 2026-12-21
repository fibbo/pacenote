import type { CoachView } from "../data-format";

const LABELS: Record<CoachView["provider"], string> = {
  "claude-code": "Claude Code",
  anthropic: "Anthropic",
  openai: "OpenAI",
  compatible: "Your coach",
};

export function coachLabel(coach: CoachView): string {
  return LABELS[coach.provider];
}

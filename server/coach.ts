// Asks the coach chosen in Settings for an updated training plan and saves it as data/plan.json.
//
// Usage: npm run coach [-- --out data]
//
// Forces an update. A sync runs the same step after it has saved activities and health.
import { parseArgs } from "node:util";
import {
  PLAN_VERSION,
  type PlanFile,
  type SyncEvent,
} from "../src/data-format.ts";
import { type Day, timeLocal, todayLocal } from "../src/days.ts";
import { askCoach } from "./ask-coach.ts";
import { CoachError } from "./coach-error.ts";
import { buildPrompt, COACH_SYSTEM_PROMPT } from "./coach-prompt.ts";
import {
  DATA_DIR,
  readCoach,
  readHealth,
  readIndex,
  readPlan,
  writePlan,
} from "./data-dir.ts";
import {
  changedSessions,
  checkDraft,
  mergePastDays,
  needsUpdate,
  PLAN_SCHEMA,
  PlanError,
} from "./plan-check.ts";

/** Whether a session from today on is gone from the new days */
function removedSessions(old: PlanFile, days: PlanFile["days"], today: Day) {
  const ids = new Set(days.flatMap((d) => d.sessions.map((s) => s.id)));
  return old.days.some(
    (d) => d.date >= today && d.sessions.some((s) => !ids.has(s.id)),
  );
}

/** Updates data/plan.json when it is out of date (or always with `force`). Failures are reported and keep the old plan. */
async function updatePlan(
  out: string,
  report: (e: SyncEvent) => void,
  o: {
    force: boolean;
    today?: Day;
    bin?: string | null;
    addresses?: { anthropic?: string; openai?: string };
    timeoutMs?: number;
  },
): Promise<"updated" | "unchanged" | "failed"> {
  const today = o.today ?? todayLocal();
  const activities = readIndex(out);
  const health = readHealth(out)?.days ?? [];
  const coach = readCoach(out);
  const plan = readPlan(out);

  const latest = activities.reduce<(typeof activities)[number] | null>(
    (a, b) => (!a || b.start > a.start ? b : a),
    null,
  );
  const basedOn: PlanFile["basedOn"] = {
    date: today,
    activityId: latest?.id ?? null,
    healthDate:
      health.findLast((h) => h.rhr != null || h.hrv != null || h.sleep != null)
        ?.date ?? null,
    notesUpdated: coach?.updated ?? null,
  };

  if (!o.force && !needsUpdate({ plan, today, ...basedOn })) {
    report({
      type: "plan",
      state: "unchanged",
      text: "The plan is up to date",
    });
    return "unchanged";
  }

  report({ type: "plan", state: "updating", text: "Updating the plan" });
  try {
    const draft = checkDraft(
      await askCoach({
        out,
        bin: o.bin,
        addresses: o.addresses,
        prompt: buildPrompt({
          today,
          time: timeLocal(new Date()),
          coach,
          plan,
          activities,
          health,
        }),
        systemPrompt: COACH_SYSTEM_PROMPT,
        schema: PLAN_SCHEMA,
        timeoutMs: o.timeoutMs ?? 300_000,
      }),
      { today, activityIds: new Set(activities.map((a) => a.id)) },
    );
    const days = mergePastDays(plan, draft, today);
    const changed = changedSessions(plan, days, today);
    writePlan(out, {
      version: PLAN_VERSION,
      generated: new Date().toISOString(),
      basedOn,
      note: draft.note,
      phases: draft.phases,
      days,
      changed,
    });
    report({ type: "saved" });
    const state =
      plan && !changed.length && !removedSessions(plan, days, today)
        ? "unchanged"
        : "updated";
    report({ type: "plan", state, text: draft.note.title });
    return state;
  } catch (error) {
    if (!(error instanceof CoachError || error instanceof PlanError))
      throw error;
    report({ type: "plan", state: "failed", text: error.message });
    return "failed";
  }
}

/** Never throws: any other error is logged and reported as a failed step, so it cannot break a sync. */
export async function runPlanStep(
  out: string,
  report: (e: SyncEvent) => void,
  o: Parameters<typeof updatePlan>[2],
): ReturnType<typeof updatePlan> {
  try {
    return await updatePlan(out, report, o);
  } catch (error) {
    console.error(error);
    report({
      type: "plan",
      state: "failed",
      text: error instanceof Error ? error.message : String(error),
    });
    return "failed";
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { out: { type: "string", default: DATA_DIR } },
  });
  const result = await runPlanStep(
    values.out,
    (e) => e.type === "plan" && console.log(e.text),
    { force: true },
  );
  if (result === "failed") process.exitCode = 1;
}

// Steps that a sync and an upload run share.
import type { Summary, SyncEvent } from "../src/data-format.ts";
import { fillBestEfforts, missingBestEfforts } from "./data-dir.ts";
import { runPlanStep } from "./coach.ts";

export type Report = (event: SyncEvent) => void;
export type PlanOptions = Omit<Parameters<typeof runPlanStep>[2], "force">;

export const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

export const dateOf = (activity: Summary) =>
  new Date(activity.local).toISOString().slice(0, 10);

export function fillMissingBestTimes(
  out: string,
  activities: Summary[],
  report: Report,
) {
  const missing = missingBestEfforts(activities).length;
  if (!missing) return;
  report({
    type: "status",
    text: `Computing best times for ${count(missing, "older activity", "older activities")}`,
  });
  fillBestEfforts(out, activities, (done, total, activity) =>
    report({
      type: "progress",
      done,
      total,
      text: `Best times: ${dateOf(activity)} ${activity.name}`,
    }),
  );
}

/** Runs the plan step. A failure is returned as its message. */
export async function planStep(
  out: string,
  report: Report,
  options: PlanOptions,
) {
  let failure = "";
  const result = await runPlanStep(
    out,
    (event) => {
      if (event.type === "plan" && event.state === "failed")
        failure = event.text;
      report(event);
    },
    { ...options, force: false },
  );
  return {
    updated: result === "updated",
    failure: result === "failed" ? failure : null,
  };
}

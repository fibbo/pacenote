// Syncs activities from Garmin Connect into data/ with the Garmin Connect Personal API.
// The key comes from data/settings.json, else from GARMIN_API_KEY.
//
// Usage: npm run sync [-- --out data]
//
// Refreshes the summaries of all activities and downloads the .fit file of every
// activity that has none in data/fit/ yet. Works on top of an imported export or
// on an empty data/ folder. It then asks Claude Code to update the training
// plan. With --only plan it does just that. With --upload <dir> it adds the
// activities of the uploaded files in <dir> instead (see upload.ts) and removes
// <dir>. When the server starts it as a child process, it
// sends its progress as SyncEvent messages instead of printing it.
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { parseArgs } from "node:util";
import type { Summary, SyncEvent } from "../src/data-format.ts";
import { type Day, todayLocal } from "../src/days.ts";
import {
  DATA_DIR,
  fillBestEfforts,
  fitPath,
  missingBestEfforts,
  readHealth,
  readIndex,
  round,
  saveFit,
  UserError,
  writeIndex,
} from "./data-dir.ts";
import { scanFit } from "./fit-scan.ts";
import { findStored, secondsOf } from "./merge.ts";
import { runPlanStep } from "./coach.ts";
import { syncHealth } from "./health.ts";
import { type ApiActivity, GarminApi, HttpError } from "./garmin-api.ts";
import { garminKey } from "./settings.ts";
import { uploadRun } from "./upload.ts";

/** What the sync uses of the Garmin Connect API */
export type SyncApi = Pick<
  GarminApi,
  "activities" | "fitFiles" | "dailySummary" | "hrvDays" | "vo2maxDays"
>;

type Report = (event: SyncEvent) => void;
type PlanOptions = Omit<Parameters<typeof runPlanStep>[2], "force">;

/** "2026-10-27 11:50:41" -> ms, reading it as UTC. For the local time this gives the wall clock, like the export. */
const asUtcMs = (s: string) => Date.parse(`${s.replace(" ", "T")}Z`);

const num = (value: unknown) => (typeof value === "number" ? value : null);

/** API activity (SI units) -> the summary format of data/index.json */
function summarize(raw: ApiActivity): Summary {
  const zones = [0, 1, 2, 3, 4, 5, 6].map((zone) =>
    num(raw[`hrTimeInZone_${zone}`]),
  );
  return {
    id: raw.activityId,
    source: "garmin",
    sourceIds: { garmin: String(raw.activityId) },
    name: raw.activityName || raw.activityType.typeKey,
    type: raw.activityType.typeKey,
    // Multisport parents have no beginTimestamp
    start: raw.beginTimestamp || asUtcMs(raw.startTimeGMT),
    local: asUtcMs(raw.startTimeLocal),
    loc: (raw.locationName as string) || null,
    dist: round(num(raw.distance), 1),
    dur: round(num(raw.duration), 1),
    mov: round(num(raw.movingDuration), 1),
    elapsed: round(num(raw.elapsedDuration), 1),
    spd: round(num(raw.averageSpeed), 3),
    maxSpd: round(num(raw.maxSpeed), 3),
    hr: num(raw.averageHR),
    maxHr: num(raw.maxHR),
    up: round(num(raw.elevationGain), 1),
    down: round(num(raw.elevationLoss), 1),
    cal: round(num(raw.calories)),
    cad:
      num(raw.averageRunningCadenceInStepsPerMinute) ||
      num(raw.averageBikingCadenceInRevPerMinute),
    pwr: num(raw.avgPower),
    np: num(raw.normPower),
    maxPwr: num(raw.maxPower),
    te: num(raw.aerobicTrainingEffect),
    ate: num(raw.anaerobicTrainingEffect),
    teLabel: (raw.trainingEffectLabel as string) ?? null,
    load: round(num(raw.activityTrainingLoad)),
    vo2: null,
    steps: num(raw.steps),
    laps: num(raw.lapCount),
    zones: zones.some((seconds) => seconds)
      ? zones.map((seconds) => Math.round(seconds ?? 0))
      : null,
    fav: !!raw.favorite,
    pr: !!raw.pr,
    lat: num(raw.startLatitude),
    lon: num(raw.startLongitude),
    track: false,
    gps: false,
  };
}

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

async function sync(out: string, report: Report) {
  const key = garminKey(out);
  if (!key)
    throw new UserError(
      "No activity source is set up. Open Settings in Pacenote and add your Garmin key.",
    );
  const status = (text: string) => report({ type: "status", text });
  status("Connecting to Garmin Connect");
  await syncWith(await GarminApi.connect(key, status), out, report, {});
}

const dateOf = (activity: Summary) =>
  new Date(activity.local).toISOString().slice(0, 10);

/** Syncs activities and health with `api`, then runs the plan step. */
export async function syncWith(
  api: SyncApi,
  out: string,
  report: Report,
  options: PlanOptions,
) {
  mkdirSync(out, { recursive: true });
  const activities = await activitiesStep(api, out, report);
  if (activities.changed) report({ type: "saved" });
  const today = options.today ?? todayLocal();
  const health = await healthStep(api, out, today, report);
  if (health.changed) report({ type: "saved" });
  const text = summaryText(activities, health, today);
  const plan = await planStep(out, report, options);
  report({
    type: "done",
    text:
      plan.failure === null
        ? text
        : `${text}. Plan not updated: ${plan.failure}`,
    changed: activities.changed || health.changed || plan.updated,
  });
}

/** Refreshes the summaries, stores missing recordings and fills missing best times */
async function activitiesStep(api: SyncApi, out: string, report: Report) {
  const status = (text: string) => report({ type: "status", text });
  const activities = readIndex(out);
  const before = JSON.stringify(activities);
  status("Loading the activity list");
  const remote = await api.activities();
  status(
    `${count(remote.length, "activity", "activities")} on Garmin Connect, ${activities.length} here`,
  );
  const { todo, added } = mergeRemote(activities, remote, out);
  const recordings = await saveRecordings(api, out, activities, todo, report);
  fillMissingBestTimes(out, activities, report);
  writeIndex(out, activities);
  return { added, recordings, changed: JSON.stringify(activities) !== before };
}

/**
 * Merges the API summaries into `activities`. Returns the activities that need a
 * recording: new ones, ones that just got their Garmin id and have none, and
 * stored ones whose file is missing from data/fit/.
 */
function mergeRemote(
  activities: Summary[],
  remote: ApiActivity[],
  out: string,
) {
  const todo: [Summary, ApiActivity][] = [];
  const byGarminId = new Map(
    activities.flatMap((a) =>
      a.sourceIds.garmin ? [[a.sourceIds.garmin, a] as const] : [],
    ),
  );
  let added = 0;
  for (const raw of remote) {
    const fresh = summarize(raw);
    const garminId = String(raw.activityId);
    const old = findStored(
      activities,
      "garmin",
      garminId,
      fresh.start,
      secondsOf(fresh),
      byGarminId,
    );
    if (!old) {
      activities.push(fresh);
      byGarminId.set(garminId, fresh);
      todo.push([fresh, raw]);
      added++;
      continue;
    }
    const justLinked = !old.sourceIds.garmin;
    updateSummary(old, fresh);
    byGarminId.set(garminId, old);
    const needsRecording =
      (justLinked && !old.track) ||
      (old.track && !existsSync(fitPath(out, old.id)));
    if (needsRecording) todo.push([old, raw]);
  }
  return { todo, added };
}

const KEEP_ON_UPDATE = ["id", "source", "sourceIds", "vo2", "track", "gps"];

/**
 * Copies `fresh` into `old`, which keeps its id. Keeps what the API lacks (VO2
 * max, sport, recording flags) and the export's finer HR zones.
 */
function updateSummary(old: Summary, fresh: Summary) {
  for (const [key, value] of Object.entries(fresh) as [
    keyof Summary,
    unknown,
  ][]) {
    if (KEEP_ON_UPDATE.includes(key)) continue;
    if (value == null || value === "" || (key === "zones" && old.zones))
      continue;
    (old as unknown as Record<string, unknown>)[key] = value;
  }
  old.source = "garmin";
  old.sourceIds.garmin = fresh.sourceIds.garmin;
}

/** Stores the recording of each `todo` activity. Returns how many it stored. */
async function saveRecordings(
  api: SyncApi,
  out: string,
  activities: Summary[],
  todo: [Summary, ApiActivity][],
  report: Report,
) {
  let recordings = 0;
  for (const [index, [activity, raw]] of todo.entries()) {
    if (await saveRecording(api, out, activity, raw)) recordings++;
    report({
      type: "progress",
      done: index + 1,
      total: todo.length,
      text: `${dateOf(activity)} ${activity.name}${activity.track ? "" : " (no recording)"}`,
    });
    if ((index + 1) % 50 === 0) writeIndex(out, activities);
  }
  return recordings;
}

/** Stores the first usable .fit file of `activity`: the one in data/fit/, else the downloaded ones */
async function saveRecording(
  api: SyncApi,
  out: string,
  activity: Summary,
  raw: ApiActivity,
) {
  activity.track = false;
  const path = fitPath(out, activity.id);
  const files = existsSync(path)
    ? [new Uint8Array(readFileSync(path))]
    : raw.manualActivity
      ? []
      : await api.fitFiles(Number(activity.sourceIds.garmin));
  for (const data of files) {
    const scan = scanFit(data);
    if (saveFit(out, activity, data, scan)) {
      activity.vo2 ||= scan?.vo2 ?? null;
      return true;
    }
  }
  return false;
}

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

/** What the sync did, without the plan step */
function summaryText(
  activities: { added: number; recordings: number; changed: boolean },
  health: { changed: boolean; failure: string | null },
  today: Day,
) {
  const { added, recordings, changed } = activities;
  const activityText = added
    ? count(added, "new activity", "new activities")
    : recordings
      ? `${count(recordings, "recording", "recordings")} downloaded`
      : changed
        ? "Activities updated"
        : null;
  return health.failure === null
    ? `${activityText ?? (health.changed ? "Health data updated" : "Everything is up to date")}, health up to ${today}`
    : `${activityText ?? "No new activities"}. Health not updated: ${health.failure}`;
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

/** Syncs health. A failure is returned instead of thrown, so the sync and the plan step still go on. */
async function healthStep(
  api: SyncApi,
  out: string,
  today: Day,
  report: Report,
): Promise<{ changed: boolean; failure: string | null }> {
  const generated = readHealth(out)?.generated;
  try {
    return {
      changed: await syncHealth(api, out, today, report),
      failure: null,
    };
  } catch (error) {
    if (!(error instanceof UserError || error instanceof HttpError))
      console.error(error);
    return {
      // Some days may have been saved before it failed
      changed: readHealth(out)?.generated !== generated,
      failure: error instanceof Error ? error.message : String(error),
    };
  }
}

async function planOnly(out: string, report: Report) {
  mkdirSync(out, { recursive: true });
  let text = "";
  const result = await runPlanStep(
    out,
    (e) => {
      if (e.type === "plan") text = e.text;
      report(e);
    },
    { force: true },
  );
  if (result === "failed") report({ type: "error", text });
  else report({ type: "done", text, changed: result === "updated" });
}

function printEvent(event: SyncEvent) {
  if (event.type === "progress")
    console.log(`  ${event.done}/${event.total} ${event.text}`);
  else if (event.type === "error") console.error(event.text);
  else if (event.type !== "saved") console.log(event.text);
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      out: { type: "string", default: DATA_DIR },
      only: { type: "string" },
      upload: { type: "string" },
    },
  });
  const send = process.send?.bind(process);
  const report = send ? (event: SyncEvent) => send(event) : printEvent;
  try {
    if (values.upload) {
      mkdirSync(values.out, { recursive: true });
      await uploadRun(values.out, values.upload, report, {});
    } else if (values.only === "plan") await planOnly(values.out, report);
    else await sync(values.out, report);
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    report({ type: "error", text: error.message });
    process.exitCode = 1;
  } finally {
    if (values.upload) rmSync(values.upload, { recursive: true, force: true });
  }
}

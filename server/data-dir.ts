// Reads and writes data/: index.json with the activity summaries, the .fit file of each activity, and health.json, coach.json, plan.json and workouts.json of the Coach tab.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  COACH_VERSION,
  DATA_VERSION,
  HEALTH_VERSION,
  isBestSport,
  isCurrentBest,
  PLAN_VERSION,
  type CoachFile,
  type HealthDay,
  type HealthFile,
  type Index,
  type PlanFile,
  type StoredBest,
  type Summary,
  type WorkoutsFile,
  WORKOUTS_VERSION,
} from "../src/data-format.ts";
import { sportOf } from "../src/sports.ts";
import { bestEfforts } from "./best-efforts.ts";
import { type FitScan, scanFit } from "./fit-scan.ts";

/** data/ in the repo, or the folder PACENOTE_DATA_DIR names */
export const DATA_DIR = process.env.PACENOTE_DATA_DIR
  ? resolve(process.env.PACENOTE_DATA_DIR)
  : join(import.meta.dirname, "..", "data");

/** A problem the user has to fix. The message says how. */
export class UserError extends Error {}

export const fitPath = (out: string, id: number) =>
  join(out, "fit", `${id}.fit`);

/**
 * Writes to a temporary file first, so readers never see a half-written file.
 * With a mode, a leftover temporary file is removed first, so the mode always applies.
 */
export function writeAtomically(
  path: string,
  data: string | Uint8Array,
  mode?: number,
) {
  mkdirSync(dirname(path), { recursive: true });
  if (mode !== undefined) rmSync(`${path}.tmp`, { force: true });
  writeFileSync(`${path}.tmp`, data, { mode });
  renameSync(`${path}.tmp`, path);
}

const unreadableIndex = (path: string, out: string) =>
  `${path} can't be read. Import your export again, or move ${out} away and sync again.`;

type RawIndex = { version: number; activities: Summary[] };

function parseIndex(path: string, out: string): RawIndex {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new UserError(unreadableIndex(path, out));
  }
}

/** Turns a version 2 index into version 3, where every activity is from Garmin. Returns whether it wrote. */
function upgradeParsed(out: string, index: RawIndex) {
  if (index.version !== 2) return false;
  if (!Array.isArray(index.activities))
    throw new UserError(unreadableIndex(join(out, "index.json"), out));
  for (const activity of index.activities) {
    activity.source = "garmin";
    activity.sourceIds = { garmin: String(activity.id) };
  }
  writeIndex(out, index.activities);
  return true;
}

/** Rewrites a version 2 index.json as version 3, where every activity is from Garmin. Returns whether it wrote. */
export function upgradeIndex(out: string) {
  const path = join(out, "index.json");
  if (!existsSync(path)) return false;
  return upgradeParsed(out, parseIndex(path, out));
}

/** The activities in data/index.json, or none when there is no such file. */
export function readIndex(out: string): Summary[] {
  const path = join(out, "index.json");
  if (!existsSync(path)) return [];
  const index = parseIndex(path, out);
  const upgraded = upgradeParsed(out, index);
  if (!upgraded && index.version !== DATA_VERSION)
    throw new UserError(
      `${path} was written by another version of Pacenote. Import your export again, or move ${out} away and sync again.`,
    );
  return index.activities;
}

export function writeIndex(out: string, activities: Summary[]) {
  activities.sort((a, b) => b.start - a.start);
  const index: Index = {
    version: DATA_VERSION,
    generated: new Date().toISOString(),
    activities,
  };
  writeAtomically(join(out, "index.json"), JSON.stringify(index));
}

/** The file as JSON, or null when it is missing, unreadable or from another version. */
function readVersioned<T extends { version: number }>(
  path: string,
  version: number,
): T | null {
  if (!existsSync(path)) return null;
  try {
    const file = JSON.parse(readFileSync(path, "utf8")) as T;
    return file?.version === version ? file : null;
  } catch {
    return null;
  }
}

export const readHealth = (out: string) =>
  readVersioned<HealthFile>(join(out, "health.json"), HEALTH_VERSION);

export function writeHealth(out: string, days: HealthDay[]) {
  days.sort((a, b) => a.date.localeCompare(b.date));
  const health: HealthFile = {
    version: HEALTH_VERSION,
    generated: new Date().toISOString(),
    days,
  };
  writeAtomically(join(out, "health.json"), JSON.stringify(health));
}

export const readCoach = (out: string) =>
  readVersioned<CoachFile>(join(out, "coach.json"), COACH_VERSION);

export function writeCoach(out: string, notes: string) {
  const coach: CoachFile = {
    version: COACH_VERSION,
    notes,
    updated: new Date().toISOString(),
  };
  writeAtomically(join(out, "coach.json"), JSON.stringify(coach));
  return coach;
}

export const readPlan = (out: string) =>
  readVersioned<PlanFile>(join(out, "plan.json"), PLAN_VERSION);

export function writePlan(out: string, plan: PlanFile) {
  writeAtomically(join(out, "plan.json"), JSON.stringify(plan));
}

export const readWorkouts = (out: string) =>
  readVersioned<WorkoutsFile>(join(out, "workouts.json"), WORKOUTS_VERSION);

export function writeWorkouts(out: string, file: WorkoutsFile) {
  writeAtomically(join(out, "workouts.json"), JSON.stringify(file));
}

/** Stores the .fit file of an activity and flags it in the summary. false when it has no samples. */
export function saveFit(
  out: string,
  activity: Summary,
  data: Uint8Array,
  scan: FitScan | null,
) {
  if (!scan?.samples) return false;
  writeAtomically(fitPath(out, activity.id), data);
  activity.track = true;
  activity.gps = scan.gps;
  activity.best = safeBestOf(activity, () => scan);
  return true;
}

/** Best efforts from the samples inside the activity's own time span */
function bestOf(activity: Summary, scan: FitScan): StoredBest {
  const sport = sportOf(activity.type);
  if (!isBestSport(sport) || !scan.gps) return { sport, times: null };
  // Without a duration, the shortest session that starts with the activity, so
  // a later leg of a multisport file never counts
  let duration = activity.elapsed ?? activity.dur ?? Infinity;
  if (!Number.isFinite(duration))
    for (const [sessionStart, sessionSeconds] of scan.spans)
      if (Math.abs(sessionStart - activity.start) < 1000)
        duration = Math.min(duration, sessionSeconds);
  if (!Number.isFinite(duration)) return { sport, times: null };
  const end = activity.start + duration * 1000;
  const times: number[] = [];
  const distances: (number | null)[] = [];
  scan.track.time.forEach((timestamp, sample) => {
    if (timestamp < activity.start || timestamp > end) return;
    times.push((timestamp - activity.start) / 1000);
    distances.push(scan.track.distance[sample]);
  });
  return { sport, times: bestEfforts(sport, times, distances) };
}

/** Like bestOf, but no times when the recording can't be read */
function safeBestOf(
  activity: Summary,
  readScan: () => FitScan | null,
): StoredBest {
  const noTimes = { sport: sportOf(activity.type), times: null };
  try {
    const scan = readScan();
    return scan ? bestOf(activity, scan) : noTimes;
  } catch {
    return noTimes;
  }
}

/** Recorded activities whose best efforts were not computed yet, or are out of date */
export const missingBestEfforts = (activities: Summary[]) =>
  activities.filter(
    (activity) =>
      activity.track && !isCurrentBest(activity.best, sportOf(activity.type)),
  );

/** Computes best efforts for recorded activities that lack them. Returns how many it filled. */
export function fillBestEfforts(
  out: string,
  activities: Summary[],
  onProgress?: (done: number, total: number, activity: Summary) => void,
) {
  const todo = missingBestEfforts(activities).filter((activity) =>
    existsSync(fitPath(out, activity.id)),
  );
  todo.forEach((activity, index) => {
    activity.best = safeBestOf(activity, () =>
      scanFit(new Uint8Array(readFileSync(fitPath(out, activity.id)))),
    );
    onProgress?.(index + 1, todo.length, activity);
  });
  return todo.length;
}

/** Rounds to `digits` decimals. Keeps null and undefined as null. */
export const round = (value: number | null | undefined, digits = 0) =>
  value == null ? null : Math.round(value * 10 ** digits) / 10 ** digits;

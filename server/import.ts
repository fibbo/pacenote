// Imports a Garmin Connect data export into data/.
//
// Usage: npm run import -- /path/to/garmin-export [--out data]
//
// Reads the activity summaries and the uploaded .fit files, matches recordings
// to activities by start time and duration, and writes:
//   data/index.json     summaries of all activities
//   data/fit/<id>.fit   the original recording of each activity, decoded by the page when opened
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { unzipSync } from "fflate";
import { recordingMismatch, type Summary } from "../src/data-format.ts";
import {
  DATA_DIR,
  fillBestEfforts,
  round,
  saveFit,
  UserError,
  writeIndex,
} from "./data-dir.ts";
import { scanFit } from "./fit-scan.ts";

/** A recording belongs to an activity that starts at most this far from it */
const MATCH_WINDOW_MS = 120_000;

/** One activity in the export's *summarizedActivities.json. Only the fields we read. */
type ExportActivity = Record<string, unknown> & { activityId: number };

const num = (value: unknown) => (typeof value === "number" ? value : null);
const str = (value: unknown) => (typeof value === "string" ? value : null);

/** The value of `key` times `scale`, rounded */
const scaled = (
  raw: ExportActivity,
  key: string,
  scale: number,
  digits: number,
) => {
  const value = num(raw[key]);
  return value == null ? null : round(value * scale, digits);
};

function readSummaries(root: string) {
  const dir = join(root, "DI_CONNECT", "DI-Connect-Fitness");
  let files: string[];
  try {
    files = readdirSync(dir).filter((file) =>
      file.endsWith("summarizedActivities.json"),
    );
  } catch {
    throw new UserError(
      `${dir} not found. Pass the folder of an unpacked Garmin data export.`,
    );
  }
  return files.flatMap((file): ExportActivity[] => {
    const content = JSON.parse(readFileSync(join(dir, file), "utf8"));
    return (Array.isArray(content) ? content[0] : content)
      .summarizedActivitiesExport;
  });
}

/** Export activity (Garmin's internal units) -> the summary format of data/index.json */
function summarize(raw: ExportActivity): Summary {
  const zones = [0, 1, 2, 3, 4, 5, 6].map((zone) =>
    num(raw[`hrTimeInZone_${zone}`]),
  );
  const type = str(raw.activityType) ?? "other";
  return {
    id: raw.activityId,
    source: "garmin",
    sourceIds: { garmin: String(raw.activityId) },
    name: str(raw.name) || str(raw.activityType) || "Activity",
    type,
    sport: str(raw.sportType),
    start: Math.trunc(num(raw.beginTimestamp) || num(raw.startTimeGmt) || 0),
    local: Math.trunc(num(raw.startTimeLocal) || num(raw.beginTimestamp) || 0),
    loc: str(raw.locationName),
    // cm, ms, 0.1 m/s
    dist: scaled(raw, "distance", 0.01, 1),
    dur: scaled(raw, "duration", 0.001, 1),
    mov: scaled(raw, "movingDuration", 0.001, 1),
    elapsed: scaled(raw, "elapsedDuration", 0.001, 1),
    spd: scaled(raw, "avgSpeed", 10, 3),
    maxSpd: scaled(raw, "maxSpeed", 10, 3),
    hr: num(raw.avgHr),
    maxHr: num(raw.maxHr),
    up: scaled(raw, "elevationGain", 0.01, 1),
    down: scaled(raw, "elevationLoss", 0.01, 1),
    cal: scaled(raw, "calories", 1 / 4.184, 0),
    cad:
      num(raw.avgDoubleCadence) ||
      2 * (num(raw.avgRunCadence) || 0) ||
      num(raw.avgBikeCadence),
    pwr: num(raw.avgPower),
    np: num(raw.normPower),
    maxPwr: num(raw.maxPower),
    te: num(raw.aerobicTrainingEffect),
    ate: num(raw.anaerobicTrainingEffect),
    teLabel: str(raw.trainingEffectLabel),
    load: scaled(raw, "activityTrainingLoad", 1, 0),
    vo2: num(raw.vO2MaxValue),
    steps: num(raw.steps),
    laps: num(raw.lapCount),
    zones: zones.some((ms) => ms)
      ? zones.map((ms) => (ms ? Math.round(ms / 1000) : 0))
      : null,
    fav: !!raw.favorite,
    pr: !!raw.pr,
    lat: num(raw.startLatitude),
    lon: num(raw.startLongitude),
    track: false,
    gps: false,
  };
}

/** Index of the first activity in `byStart` that starts at or after `start` */
function firstFrom(byStart: Summary[], start: number) {
  let lo = 0,
    hi = byStart.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (byStart[mid].start < start) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The activity starting within 2 minutes of `start` (ms) that fits best, also by duration (s). */
function findActivity(byStart: Summary[], start: number, seconds: number) {
  let best: Summary | null = null;
  let bestMismatch = Infinity;
  for (
    let index = firstFrom(byStart, start - MATCH_WINDOW_MS);
    index < byStart.length && byStart[index].start <= start + MATCH_WINDOW_MS;
    index++
  ) {
    const activity = byStart[index];
    const mismatch = recordingMismatch(
      activity.start,
      activity.elapsed || activity.dur || 0,
      start,
      seconds,
    );
    if (mismatch < bestMismatch) {
      bestMismatch = mismatch;
      best = activity;
    }
  }
  return best;
}

/** The zip files of uploaded recordings, empty when the export has none */
function recordingZips(root: string) {
  const zipDir = join(root, "DI_CONNECT", "DI-Connect-Uploaded-Files");
  try {
    return readdirSync(zipDir)
      .filter((file) => file.endsWith(".zip"))
      .sort()
      .map((file) => join(zipDir, file));
  } catch {
    console.log(`${zipDir} not found, importing summaries without recordings`);
    return [];
  }
}

/** Stores each .fit file of `zip` with the activity it belongs to */
function importZip(
  zip: string,
  byStart: Summary[],
  out: string,
  counts: { scanned: number; matched: number },
) {
  const files = Object.values(
    unzipSync(readFileSync(zip), {
      filter: (file) => file.name.toLowerCase().endsWith(".fit"),
    }),
  );
  for (const [index, data] of files.entries()) {
    if (index % 2000 === 0)
      console.log(
        `  ${basename(zip)}: ${index}/${files.length} files, ${counts.matched} matched`,
      );
    counts.scanned++;
    const scan = scanFit(data);
    for (const [start, seconds] of scan?.spans ?? []) {
      const activity = findActivity(byStart, start, seconds);
      if (activity && !activity.track && saveFit(out, activity, data, scan))
        counts.matched++;
    }
  }
}

function importExport(root: string, out: string) {
  const activities = readSummaries(root).map(summarize);
  const byStart = [...activities].sort((a, b) => a.start - b.start);
  console.log(`${activities.length} activities in summaries`);
  const counts = { scanned: 0, matched: 0 };
  for (const zip of recordingZips(root)) importZip(zip, byStart, out, counts);
  fillBestEfforts(out, activities);
  writeIndex(out, activities);
  console.log(
    `Done: ${counts.scanned} .fit files scanned, ${counts.matched}/${activities.length} activities have recordings.`,
  );
  console.log(`Wrote ${out}`);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string", default: DATA_DIR } },
});
if (positionals.length !== 1) {
  console.error("Usage: npm run import -- /path/to/garmin-export [--out data]");
  process.exit(2);
}
try {
  importExport(positionals[0], values.out);
} catch (error) {
  if (!(error instanceof UserError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}

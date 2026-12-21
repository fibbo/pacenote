// Finds the stored copy of an activity from any source, so none shows up twice.
import {
  recordingMismatch,
  type Source,
  type Summary,
} from "../src/data-format.ts";
import { saveFit } from "./data-dir.ts";
import { scanFit } from "./fit-scan.ts";
import { summariesFromFit } from "./fit-summary.ts";

/** Two copies are the same activity when start and duration differ by less than this in total */
export const MATCH_SECONDS = 60;

export const secondsOf = (a: Summary) => a.elapsed || a.dur || 0;

const idFrom = (a: Summary, source: Source) =>
  source === "file" ? undefined : a.sourceIds[source];

/** The stored activity with this id from `source`, else the closest one that has no id from it yet */
export function findStored(
  activities: Summary[],
  source: Source,
  sourceId: string | null,
  start: number,
  seconds: number,
): Summary | null {
  if (sourceId != null) {
    const same = activities.find((a) => idFrom(a, source) === sourceId);
    if (same) return same;
  }
  let best: Summary | null = null;
  let bestMismatch = MATCH_SECONDS;
  for (const a of activities) {
    if (idFrom(a, source) != null) continue;
    const mismatch = recordingMismatch(a.start, secondsOf(a), start, seconds);
    if (mismatch < bestMismatch) [best, bestMismatch] = [a, mismatch];
  }
  return best;
}

export function freeId(activities: Summary[], start: number) {
  const used = new Set(activities.map((a) => a.id));
  let id = start;
  while (used.has(id)) id++;
  return id;
}

/**
 * Adds the activities of a .fit file to `activities` and stores their recordings.
 * One that is already stored only gets its id from `source`, and the recording if it has none.
 */
export function addFitActivities(
  out: string,
  activities: Summary[],
  data: Uint8Array,
  source: "polar" | "file",
  sourceId: string | null,
): { added: Summary[]; known: Summary[] } {
  const added: Summary[] = [];
  const known: Summary[] = [];
  const scan = scanFit(data);
  if (!scan) return { added, known };
  for (const fresh of summariesFromFit(scan, source, sourceId)) {
    const stored = findStored(
      activities,
      source,
      sourceId,
      fresh.start,
      secondsOf(fresh),
    );
    if (stored) {
      if (source === "polar" && sourceId) stored.sourceIds.polar = sourceId;
      if (!stored.track) saveFit(out, stored, data, scan);
      known.push(stored);
    } else {
      fresh.id = freeId(activities, fresh.start);
      saveFit(out, fresh, data, scan);
      activities.push(fresh);
      added.push(fresh);
    }
  }
  return { added, known };
}

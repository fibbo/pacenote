// Finds the stored copy of an activity from any source, so none shows up twice.
import {
  recordingMismatch,
  type Source,
  type Summary,
} from "../src/data-format.ts";
import { saveFit } from "./data-dir.ts";
import type { FitScan } from "./fit-scan.ts";
import { summariesFromFit } from "./fit-summary.ts";

/** Two copies are the same activity when start and duration differ by less than this in total */
export const MATCH_SECONDS = 60;

export const secondsOf = (a: Summary) => a.elapsed || a.dur || 0;

const idFrom = (a: Summary, source: Source) =>
  source === "file" ? undefined : a.sourceIds[source];

/**
 * The stored activity with this id from `source`, else the closest one that has no id from it yet.
 * `byId` maps ids from `source` to activities, to skip searching for the id.
 */
export function findStored(
  activities: Summary[],
  source: Source,
  sourceId: string | null,
  start: number,
  seconds: number,
  byId?: Map<string, Summary>,
): Summary | null {
  if (sourceId != null) {
    const same = byId
      ? byId.get(sourceId)
      : activities.find((a) => idFrom(a, source) === sourceId);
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
 * Adds the activities of a .fit file, with `scan` from scanFit, to `activities` and stores their recordings.
 * One that is already stored only gets its id from `source`, and the recording if it has none.
 * `recorded` are the stored ones that got their recording.
 */
export function addFitActivities(
  out: string,
  activities: Summary[],
  data: Uint8Array,
  scan: FitScan,
  source: "polar" | "file",
  sourceId: string | null,
): { added: Summary[]; known: Summary[]; recorded: Summary[] } {
  const added: Summary[] = [];
  const known: Summary[] = [];
  const recorded: Summary[] = [];
  for (const fresh of summariesFromFit(scan, source, sourceId)) {
    const freshId = fresh.sourceIds.polar ?? null;
    const stored = findStored(
      activities,
      source,
      freshId,
      fresh.start,
      secondsOf(fresh),
    );
    if (stored) {
      if (freshId) stored.sourceIds.polar = freshId;
      if (!stored.track && saveFit(out, stored, data, scan)) {
        stored.vo2 ||= scan.vo2;
        recorded.push(stored);
      }
      known.push(stored);
    } else {
      fresh.id = freeId(activities, fresh.start);
      saveFit(out, fresh, data, scan);
      activities.push(fresh);
      added.push(fresh);
    }
  }
  return { added, known, recorded };
}

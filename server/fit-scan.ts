// Reads what an activity summary needs from a .fit file.
import { type ActivityMesg, Decoder, Stream } from "@garmin/fitsdk";

export interface FitScan {
  /**
   * [start ms, seconds] of each activity in the file. A multisport file has one
   * per session (swim, bike, ...) plus one for the whole file, which belongs to
   * the multisport activity.
   */
  spans: [number, number][];
  /** Number of records with a timestamp */
  samples: number;
  /** Time (UTC ms) and distance (m) of each record */
  track: { time: number[]; distance: (number | null)[] };
  gps: boolean;
  vo2: number | null;
  /** One per session message with a start time, in file order */
  sessions: FitSession[];
  /** Local time minus UTC from the activity message, ms. null when it has none. */
  localOffsetMs: number | null;
}

export interface FitSession {
  start: number;
  sport: string | null;
  subSport: string | null;
  /** The decoded session message */
  values: Record<string, unknown>;
}

const FIT_EPOCH_S = 631065600;

const ms = (v: unknown) =>
  v instanceof Date && Number.isFinite(v.getTime()) ? v.getTime() : null;

/**
 * VO2 max from Garmin's undocumented message 140, if the activity produced an
 * estimate: field 7 × 3.5 / 65536, unless field 29 is 0.
 */
function vo2Of(messages: Record<string, unknown>) {
  const list = (messages[140] ?? []) as Record<number, unknown>[];
  for (const m of list) {
    const estimate = m[7],
      measured = m[29];
    if (Number.isInteger(estimate) && estimate && measured !== 0)
      return Math.round(((estimate as number) * 3.5) / 65536);
  }
  return null;
}

// The SDK's types say Date, but it decodes localTimestamp as a number of seconds.
function localOffsetOf(activity: ActivityMesg | undefined) {
  const utc = ms(activity?.timestamp),
    local = activity?.localTimestamp as unknown;
  if (utc == null || typeof local !== "number") return null;
  return (local + FIT_EPOCH_S) * 1000 - utc;
}

/** Why a .fit file gives no scan */
export type FitProblem = "unreadable" | "not an activity" | "empty";

/** null when the file is not an activity or can't be read. */
export function scanFit(data: Uint8Array): FitScan | null {
  const scan = readFit(data);
  return typeof scan === "string" ? null : scan;
}

/** The scan of an activity file, else why there is none. */
export function readFit(data: Uint8Array): FitScan | FitProblem {
  let messages;
  try {
    ({ messages } = new Decoder(Stream.fromByteArray(data)).read({
      includeUnknownData: true,
    }));
  } catch {
    return "unreadable";
  }
  // A truncated file still gives the messages read before the damage.
  const fileId = messages.fileIdMesgs?.[0];
  if (!fileId) return "unreadable";
  if (fileId.type !== "activity") return "not an activity";

  let first: number | null = null,
    last: number | null = null,
    samples = 0,
    gps = false;
  const track: FitScan["track"] = { time: [], distance: [] };
  for (const r of messages.recordMesgs ?? []) {
    const t = ms(r.timestamp);
    if (t == null) continue;
    samples++;
    track.time.push(t);
    track.distance.push(typeof r.distance === "number" ? r.distance : null);
    first ??= t;
    last = t;
    if (!gps) {
      const lat = r.positionLat,
        lon = r.positionLong;
      gps =
        Number.isInteger(lat) &&
        Number.isInteger(lon) &&
        (lat !== 0 || lon !== 0);
    }
  }
  const sessions: [number, number][] = [];
  const fitSessions: FitSession[] = [];
  for (const s of messages.sessionMesgs ?? []) {
    const start = ms(s.startTime);
    if (start == null) continue;
    sessions.push([start, Number(s.totalElapsedTime) || 0]);
    fitSessions.push({
      start,
      sport: typeof s.sport === "string" ? s.sport : null,
      subSport: typeof s.subSport === "string" ? s.subSport : null,
      values: { ...s },
    });
  }
  if (first == null || last == null) {
    if (!sessions.length) return "empty";
    first = last = sessions[0][0];
  }

  let spans: [number, number][];
  if (sessions.length > 1) {
    const start = sessions[0][0];
    spans = [...sessions, [start, (last - start) / 1000]];
  } else if (sessions.length) spans = sessions;
  else spans = [[first, (last - first) / 1000]];
  return {
    spans,
    samples,
    track,
    gps,
    vo2: vo2Of(messages as Record<string, unknown>),
    sessions: fitSessions,
    localOffsetMs: localOffsetOf(messages.activityMesgs?.[0]),
  };
}

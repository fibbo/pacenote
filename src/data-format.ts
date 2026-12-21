// The format of data/index.json, shared by the app and the scripts in server/ that write it.
// The summaries use short keys to stay small.
// Node runs server/ without a build step, so this file must not import anything.

/** Bump when the format of data/ changes */
export const DATA_VERSION = 3;

type Num = number | null;

/** Sports that get best times over set distances */
export type BestSport = "run" | "bike" | "hike";

export const BEST: Record<
  BestSport,
  {
    /** m */
    distances: number[];
    labels: string[];
    /** Times below these are not believable, s */
    floors: number[];
    /** No step may add more than this speed allows, m/s */
    maxSpeed: number;
  }
> = {
  // Floors just under the men's world records
  run: {
    distances: [5000, 10000, 15000, 21097.5, 42195],
    labels: ["5 km", "10 km", "15 km", "Half marathon", "Marathon"],
    floors: [750, 1560, 2400, 3360, 7200],
    maxSpeed: 7,
  },
  // 90 km/h, fast downhill
  bike: {
    distances: [10000, 20000, 40000, 100000],
    labels: ["10 km", "20 km", "40 km", "100 km"],
    floors: [400, 800, 1600, 4000],
    maxSpeed: 25,
  },
  hike: {
    distances: [5000, 10000, 20000],
    labels: ["5 km", "10 km", "20 km"],
    floors: [750, 1560, 3200],
    maxSpeed: 7,
  },
};

export const isBestSport = (sport: string): sport is BestSport => sport in BEST;

/** Best times of one activity, as stored in Summary.best */
export interface StoredBest {
  sport: string;
  times: Num[] | null;
}

/** Whether stored best times are in the current format and for `sport` */
export const isCurrentBest = (
  best: Summary["best"],
  sport: string,
): best is StoredBest => !!best && !Array.isArray(best) && best.sport === sport;

/** Where an activity's summary fields came from */
export type Source = "garmin" | "polar" | "file";

/** One activity in data/index.json */
export interface Summary {
  id: number;
  source: Source;
  /** The activity's id at each source it came from. A file has none. */
  sourceIds: { garmin?: string; polar?: string };
  name: string;
  /** Garmin activity type, e.g. "trail_running" */
  type: string;
  /** Garmin sport, e.g. "RUNNING". Only in activities from an export. */
  sport?: string | null;
  /** UTC start, ms */
  start: number;
  /** Local wall-clock start, as if it were UTC, ms */
  local: number;
  loc: string | null;
  /** m */
  dist: Num;
  /** s */
  dur: Num;
  /** Moving time, s */
  mov: Num;
  /** s */
  elapsed: Num;
  /** m/s */
  spd: Num;
  maxSpd: Num;
  hr: Num;
  maxHr: Num;
  /** m */
  up: Num;
  down: Num;
  /** kcal */
  cal: Num;
  /** steps/min on foot, rpm on the bike */
  cad: Num;
  /** W */
  pwr: Num;
  np: Num;
  maxPwr: Num;
  /** Training effect */
  te: Num;
  ate: Num;
  teLabel: string | null;
  load: Num;
  vo2: Num;
  /**
   * Fastest clock time per BEST[sport] distance, s, null where no stretch
   * covers it. `times` is null for other sports and recordings without GPS.
   * Computed again when missing, an array (older format) or for another sport.
   */
  best?: StoredBest | Num[] | null;
  steps: Num;
  laps: Num;
  /** Seconds below zone 1, in zones 1-5 and above zone 5 */
  zones: number[] | null;
  fav: boolean;
  pr: boolean;
  lat: Num;
  lon: Num;
  /** Whether data/fit/<id>.fit exists */
  track: boolean;
  /** Whether the recording has GPS positions */
  gps: boolean;
}

export interface Index {
  version: number;
  /** When the file was written, ISO 8601 */
  generated: string;
  activities: Summary[];
}

export const HEALTH_VERSION = 1;
export const COACH_VERSION = 1;
export const PLAN_VERSION = 1;

/** One day in data/health.json */
export interface HealthDay {
  date: string;
  rhr: Num;
  rhr7: Num;
  /** s */
  sleep: Num;
  stress: Num;
  bbWake: Num;
  bbHigh: Num;
  bbLow: Num;
  spo2: Num;
  resp: Num;
  /** ms */
  hrv: Num;
  hrvWeek: Num;
  hrvLow: Num;
  hrvHigh: Num;
  hrvStatus: string | null;
  vo2Run: Num;
  vo2Bike: Num;
}

export interface HealthFile {
  version: number;
  generated: string;
  /** Oldest first */
  days: HealthDay[];
}

/** data/coach.json: the notes the user wrote for the coach */
export interface CoachFile {
  version: number;
  notes: string;
  /** ISO 8601 */
  updated: string;
}

export const PLAN_SPORTS = [
  "run",
  "bike",
  "swim",
  "hike",
  "strength",
  "other",
] as const;
export type PlanSport = (typeof PLAN_SPORTS)[number];

export interface PlanSession {
  id: string;
  sport: PlanSport;
  title: string;
  /** The line under the title in the calendar cell */
  short: string;
  minutes: number;
  km: number | null;
  /** e.g. "Z2", "4:50-5:00/km" or "Z4, 4:10-4:15/km" */
  intensity: string;
  warmup: string;
  main: string;
  cooldown: string;
  why: string;
  /** Past sessions only */
  status: "done" | "missed" | "moved" | null;
  /** The day it was done instead, when moved */
  movedTo: string | null;
  activityIds: number[];
}

export interface PlanDay {
  date: string;
  sessions: PlanSession[];
}

export interface PlanPhase {
  name: string;
  start: string;
  end: string;
  focus: string;
}

/** What Claude returns */
export interface PlanDraft {
  note: { title: string; text: string };
  phases: PlanPhase[];
  days: PlanDay[];
}

/** data/plan.json */
export interface PlanFile extends PlanDraft {
  version: number;
  generated: string;
  basedOn: {
    date: string;
    activityId: number | null;
    healthDate: string | null;
    notesUpdated: string | null;
  };
  /** Ids of sessions that differ from the previous plan */
  changed: string[];
}

export const WORKOUTS_VERSION = 1;

/** A session sent to the watch as a Garmin workout */
export interface SentWorkout {
  workoutId: number;
  scheduledId: number | null;
  /** ISO 8601 */
  sentAt: string;
  /** sessionHash() of the session when it was sent */
  sessionHash: string;
  steps: string[];
  /** Why the send failed after the upload, null when it worked */
  error: string | null;
}

/** data/workouts.json */
export interface WorkoutsFile {
  version: number;
  /** By session id */
  sessions: Record<string, SentWorkout>;
}

/**
 * How badly a recording fits an activity: the difference in start time plus
 * the difference in duration, both in seconds.
 */
export const recordingMismatch = (
  activityStart: number,
  activitySeconds: number,
  recordingStart: number,
  recordingSeconds: number,
) =>
  Math.abs(activityStart - recordingStart) / 1000 +
  Math.abs(activitySeconds - recordingSeconds);

/** What a sync reports while it runs. The server streams these to the page as JSON lines. */
export type SyncEvent =
  | { type: "status"; text: string }
  | { type: "progress"; done: number; total: number; text: string }
  | { type: "done"; text: string; changed: boolean }
  | { type: "error"; text: string }
  /** data/ changed mid-run; the page reloads it */
  | { type: "saved" }
  | {
      type: "plan";
      state: "updating" | "updated" | "unchanged" | "failed";
      text: string;
    };

/** What the server runs: a sync, only the plan update, or adding uploaded files */
export type RunKind = "sync" | "plan" | "upload";

/** The response header that names the kind of the run being streamed */
export const RUN_KIND_HEADER = "X-Pacenote-Run";

/** Why files can't be added during a run of each kind */
export const UPLOAD_BUSY: Record<RunKind, string> = {
  sync: "A sync is running. Add the files when it is done.",
  plan: "The plan is being updated. Add the files when it is done.",
  upload: "Files are being added. Add these when they are done.",
};

/** A secret as the page sees it: whether it is set and its last 4 characters */
export type SecretView = { set: false } | { set: true; last4: string };

export type SyncSource = "garmin";

export type CoachProvider =
  "claude-code" | "anthropic" | "openai" | "compatible";

export type SecretName =
  | "garmin.apiKey"
  | "coach.anthropic.apiKey"
  | "coach.openai.apiKey"
  | "coach.compatible.apiKey";

export interface CoachView {
  provider: CoachProvider;
  /** Claude Code was found on this computer */
  claudeCode: { found: boolean };
  anthropic: { apiKey: SecretView; model: string | null; defaultModel: string };
  openai: { apiKey: SecretView; model: string | null; defaultModel: string };
  compatible: {
    address: string | null;
    apiKey: SecretView;
    model: string | null;
  };
}

export interface SettingsView {
  garmin: {
    apiKey: SecretView;
    /** The settings have no key but GARMIN_API_KEY is set */
    fromEnv: boolean;
  };
  coach: CoachView;
  /** The sources the Sync button can sync */
  sources: SyncSource[];
}

export interface SettingsUpdate {
  /** An empty secret keeps the stored one */
  garmin?: { apiKey?: string };
  coach?: {
    provider?: CoachProvider;
    /** An empty model means the default, an empty address clears it */
    anthropic?: { apiKey?: string; model?: string };
    openai?: { apiKey?: string; model?: string };
    compatible?: { address?: string; apiKey?: string; model?: string };
  };
  remove?: SecretName[];
}

import { addDays, dayOfLocal, type Day } from "../days.ts";
import type { HealthDay } from "../data-format.ts";
import type { Activity } from "../types.ts";

export type Trend = "good" | "bad" | "flat";

export interface Tile {
  key: string;
  label: string;
  value: string;
  unit: string;
  note: string;
  trend: Trend;
}

export type Range = "8w" | "3m" | "1y";

export interface HealthSeries {
  dates: Day[];
  rhr: (number | null)[];
  hrv: (number | null)[];
  hrvLow: (number | null)[];
  hrvHigh: (number | null)[];
  sleepHours: (number | null)[];
  load: number[];
}

const RANGE_DAYS: Record<Range, number> = { "8w": 56, "3m": 91, "1y": 365 };

/** `day` and the `count - 1` days before it, newest first */
const lastDays = (day: Day, count: number): Day[] =>
  Array.from({ length: count }, (_, offset) => addDays(day, -offset));

const hasLoad = (activities: Activity[]) =>
  activities.some((activity) => activity.trainingLoad != null);

function loadByDay(activities: Activity[]): Map<Day, number> {
  const byDay = new Map<Day, number>();
  for (const activity of activities) {
    const day = dayOfLocal(activity.localStart.getTime());
    byDay.set(day, (byDay.get(day) ?? 0) + (activity.trainingLoad ?? 0));
  }
  return byDay;
}

const sumLoad = (byDay: Map<Day, number>, day: Day, days: number) =>
  lastDays(day, days).reduce((sum, date) => sum + (byDay.get(date) ?? 0), 0);

/** Load of the 7 days up to `day`, and the weekly average of the 28 days up to `day` */
export function trainingLoad(
  activities: Activity[],
  day: Day,
): { acute: number; chronicWeekly: number } {
  const byDay = loadByDay(activities);
  return {
    acute: sumLoad(byDay, day, 7),
    chronicWeekly: sumLoad(byDay, day, 28) / 4,
  };
}

type Field = "rhr" | "hrv" | "bbWake" | "vo2Run" | "sleep";

function mean(values: number[]): number | null {
  return values.length === 0
    ? null
    : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function meanOver(
  byDate: Map<Day, HealthDay>,
  field: Field,
  today: Day,
  days: number,
): number | null {
  return mean(
    lastDays(today, days)
      .map((date) => byDate.get(date)?.[field])
      .filter((value) => value != null),
  );
}

/** Newest day with a value, looking back `days` days from `today` */
function latestDay(
  byDate: Map<Day, HealthDay>,
  field: Field,
  today: Day,
  days: number,
): HealthDay | null {
  for (const date of lastDays(today, days)) {
    const day = byDate.get(date);
    if (day?.[field] != null) return day;
  }
  return null;
}

function tile(
  key: string,
  label: string,
  value: string,
  unit: string,
  note = "",
  trend: Trend = "flat",
): Tile {
  return { key, label, value, unit, note, trend };
}

function arrow(diff: number): string {
  return diff < 0 ? "↓" : "↑";
}

/** Steady is decided on the raw difference, then the size is rounded for display */
function compare(
  difference: number,
  suffix: string,
  unit: string,
  higherIsGood: boolean,
  steadyBelow = 1,
): { note: string; trend: Trend } {
  if (Math.abs(difference) < steadyBelow)
    return { note: "→ steady", trend: "flat" };
  const good = difference > 0 === higherIsGood;
  return {
    note: `${arrow(difference)} ${Math.round(Math.abs(difference))}${unit} ${suffix}`,
    trend: good ? "good" : "bad",
  };
}

function vsAverage(
  byDate: Map<Day, HealthDay>,
  field: "rhr" | "bbWake",
  label: string,
  unit: string,
  higherIsGood: boolean,
  today: Day,
): Tile | null {
  const latest = latestDay(byDate, field, today, 3)?.[field];
  if (latest == null) return null;
  const avg = meanOver(byDate, field, today, 28);
  const value = String(Math.round(latest));
  if (avg == null) return tile(field, label, value, unit);
  const { note, trend } = compare(
    latest - avg,
    "vs 4 wk avg",
    "",
    higherIsGood,
  );
  return tile(field, label, value, unit, note, trend);
}

function hrvTile(byDate: Map<Day, HealthDay>, today: Day): Tile | null {
  const day = latestDay(byDate, "hrv", today, 3);
  if (!day || day.hrv == null) return null;
  let note = "";
  let trend: Trend = "flat";
  if (day.hrvStatus != null) {
    const status = day.hrvStatus.replaceAll("_", " ").toLowerCase();
    note = status.charAt(0).toUpperCase() + status.slice(1);
    if (day.hrvLow != null && day.hrvHigh != null)
      note += ` · base ${day.hrvLow}-${day.hrvHigh}`;
    trend = day.hrvStatus === "BALANCED" ? "good" : "bad";
  }
  return tile(
    "hrv",
    "HRV (last night)",
    String(Math.round(day.hrv)),
    "ms",
    note,
    trend,
  );
}

function sleepTile(byDate: Map<Day, HealthDay>, today: Day): Tile | null {
  const label = "Sleep (7 day avg)";
  const recent = meanOver(byDate, "sleep", today, 7);
  if (recent == null) return null;
  const total = Math.round(recent / 60);
  const value = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  const avg = meanOver(byDate, "sleep", today, 28);
  if (avg == null) return tile("sleep", label, value, "");
  const { note, trend } = compare(
    (recent - avg) / 60,
    "vs 4 wk avg",
    " min",
    true,
    5,
  );
  return tile("sleep", label, value, "", note, trend);
}

function vo2Tile(byDate: Map<Day, HealthDay>, today: Day): Tile | null {
  const label = "VO2max (run)";
  let latest: number | null = null;
  let older: number | null = null;
  const cutoff = addDays(today, -28);
  for (const date of [...byDate.keys()].sort()) {
    const vo2 = byDate.get(date)?.vo2Run;
    if (vo2 == null) continue;
    if (date <= today) latest = vo2;
    if (date <= cutoff) older = vo2;
  }
  if (latest == null) return null;
  const value = String(Math.round(latest));
  if (older == null) return tile("vo2Run", label, value, "");
  const { note, trend } = compare(latest - older, "vs 4 wk ago", "", true);
  return tile("vo2Run", label, value, "", note, trend);
}

function loadTile(activities: Activity[], today: Day): Tile | null {
  if (!hasLoad(activities)) return null;
  const { acute, chronicWeekly } = trainingLoad(activities, today);
  const value = String(Math.round(acute));
  const unit = `/ ${Math.round(chronicWeekly)}`;
  const label = "Load 7 d / 28 d avg";
  if (chronicWeekly === 0) return tile("load", label, value, unit);
  // The zone follows the ratio as it is shown
  const ratio = Math.round((acute / chronicWeekly) * 100) / 100;
  const zone = ratio < 0.8 ? "low" : ratio > 1.3 ? "high" : "in range";
  return tile(
    "load",
    label,
    value,
    unit,
    `ratio ${ratio.toFixed(2)} · ${zone}`,
    zone === "in range" ? "good" : "bad",
  );
}

/** Older files store 0 seconds of sleep for nights without data */
function indexByDate(days: HealthDay[]): Map<Day, HealthDay> {
  return new Map(
    days.map((day) => [
      day.date,
      day.sleep != null && day.sleep <= 0 ? { ...day, sleep: null } : day,
    ]),
  );
}

export function healthTiles(
  days: HealthDay[],
  activities: Activity[],
  today: Day,
): Tile[] {
  const byDate = indexByDate(days);
  return [
    vsAverage(byDate, "rhr", "Resting HR", "bpm", false, today),
    hrvTile(byDate, today),
    sleepTile(byDate, today),
    vsAverage(byDate, "bbWake", "Body Battery at wake", "", true, today),
    vo2Tile(byDate, today),
    loadTile(activities, today),
  ].filter((tile) => tile != null);
}

const hasValue = (values: (number | null)[]) =>
  values.some((value) => value != null);

/** Whether there is anything to show at all, whatever the range */
export function hasHealthData(
  days: HealthDay[],
  activities: Activity[],
): boolean {
  const fields = ["rhr", "hrv", "sleep", "bbWake", "vo2Run"] as const;
  return (
    hasLoad(activities) ||
    days.some((day) => fields.some((field) => (day[field] ?? 0) > 0))
  );
}

export function chartsWithData(
  series: HealthSeries,
  activities: Activity[],
): { rhr: boolean; hrv: boolean; sleep: boolean; load: boolean } {
  return {
    rhr: hasValue(series.rhr),
    hrv: hasValue(series.hrv),
    sleep: hasValue(series.sleepHours),
    load: hasLoad(activities),
  };
}

export function healthSeries(
  days: HealthDay[],
  activities: Activity[],
  today: Day,
  range: Range,
): HealthSeries {
  const byDate = indexByDate(days);
  const byDay = loadByDay(activities);
  const dates = lastDays(today, RANGE_DAYS[range]).reverse();
  const pick = (valueOf: (day: HealthDay) => number | null) =>
    dates.map((date) => {
      const day = byDate.get(date);
      return day ? valueOf(day) : null;
    });
  return {
    dates,
    rhr: pick((day) => day.rhr),
    hrv: pick((day) => day.hrv),
    hrvLow: pick((day) => day.hrvLow),
    hrvHigh: pick((day) => day.hrvHigh),
    sleepHours: pick((day) =>
      day.sleep == null ? null : Math.round((day.sleep / 3600) * 100) / 100,
    ),
    load: dates.map((date) => byDay.get(date) ?? 0),
  };
}

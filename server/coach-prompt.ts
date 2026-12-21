// The coach's system prompt and the data prompt sent to Claude on stdin.

import type {
  CoachFile,
  HealthDay,
  PlanFile,
  Summary,
} from "../src/data-format.ts";
import {
  addDays,
  dayOfLocal,
  daysBetween,
  mondayOf,
  weekdayName,
} from "../src/days.ts";
import type { Day } from "../src/days.ts";
import { sportOf } from "../src/sports.ts";
import { INTENSITY_FORMAT, planWindow } from "./plan-check.ts";

/** The coach's role and rules */
export const COACH_SYSTEM_PROMPT = `You are a running coach for one athlete. You keep a training plan up to date from the athlete's activities, health data and notes. The plan covers 5 calendar weeks, called the plan window: last week, this week and the three weeks after. Your answer is only the plan, in the JSON format you are given.

The athlete's goals and limits are in the notes. Plan toward them. Respect the days and limits the notes rule out. The phases run from today to the last goal named in the notes, and they must fit all goals.

Plan window and past days:
- If there is no current plan, leave the days before today without sessions.
- Otherwise the days before today are already planned. For a past session, keep its id and its day exactly as in the current plan. Only fill status, movedTo and activityIds, and do not change their other fields.
- The status is "done", "missed" or "moved" (set movedTo to the day it was done instead), or null when the day had no session.
- Activity ids must come from the activity list. Match activities to sessions by day, sport and size.
- To reschedule a missed session, add a new session with a new id on a future day.

Format rules:
- Only list days inside the plan window. Dates are YYYY-MM-DD, and each date is listed at most once.
- Session ids are unique across the whole plan.
- Sessions after today have status null and movedTo null. A session today is "done" when a matching activity exists (set its activityIds), otherwise its status is null.
- Minutes are 0 to 600. Km is 0 to 200, or null.
- Sport is one of run, bike, swim, hike, strength, other.
- Intensity: ${INTENSITY_FORMAT}
- Short is the line in the calendar cell, the time and the zone, for example "40 min Z2". Keep it under 20 characters.

Units in the data: activity zones are 7 values in minutes (below zone 1, zones 1 to 5, above zone 5). Health sleep is in seconds and hrv is in ms. Health data may be missing. Then judge tiredness from the activities and the notes alone.

Future days:
- Give every session a stable id. Keep the id of every future session you keep or move between future days.
- Change future sessions only when there is a reason, for example missed sessions, tiredness shown by the health data, or changed notes. Prefer changing the next few days.
- Use only the sports in the schema. Rest days have no sessions.
- Base paces and heart rate zones on the athlete's data, not on generic tables.
- Do not plan more than the athlete can build up to. Increase load gradually and include easier weeks.

The note:
- The title is short.
- The text explains in 2 to 4 plain sentences what changed and why. Speak to the athlete as "you".
- Write in plain, simple English. Never use the em dash. Use a plain dash instead.`;

type Input = {
  today: Day;
  /** Local time of day, "HH:MM" */
  time: string;
  coach: CoachFile | null;
  plan: PlanFile | null;
  activities: Summary[];
  health: HealthDay[];
};

const mmss = (secPerKm: number) => {
  const s = Math.round(secPerKm);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}/km`;
};

const round = (n: number, digits = 1) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

function speedOf(a: Summary): string | undefined {
  if (!a.spd || a.spd <= 0) return undefined;
  const sport = sportOf(a.type);
  if (sport === "run" || sport === "hike") return mmss(1000 / a.spd);
  if (sport === "bike") return `${round(a.spd * 3.6)} km/h`;
  return undefined;
}

function activityRow(a: Summary) {
  const speed = speedOf(a);
  const sport = sportOf(a.type);
  return {
    id: a.id,
    day: dayOfLocal(a.local),
    sport,
    type: a.type,
    name: a.name,
    km: round((a.dist ?? 0) / 1000),
    minutes: Math.round((a.dur ?? 0) / 60),
    ...(speed ? { [sport === "bike" ? "speed" : "pace"]: speed } : {}),
    hr: a.hr,
    maxHr: a.maxHr,
    zones: a.zones?.map((s) => Math.round(s / 60)) ?? null,
    te: a.te,
    teLabel: a.teLabel,
    load: a.load,
  };
}

function weeklyRunning(activities: Summary[], today: Day) {
  const first = mondayOf(addDays(today, -365));
  const weeks = new Map<Day, { m: number; s: number }>();
  for (let d = first; d <= today; d = addDays(d, 7))
    weeks.set(d, { m: 0, s: 0 });
  for (const a of activities) {
    if (sportOf(a.type) !== "run") continue;
    const w = weeks.get(mondayOf(dayOfLocal(a.local)));
    if (!w) continue;
    w.m += a.dist ?? 0;
    w.s += a.dur ?? 0;
  }
  return [...weeks].map(([monday, w]) => ({
    monday,
    km: round(w.m / 1000),
    minutes: Math.round(w.s / 60),
  }));
}

function average(values: (number | null)[]): number | null {
  const v = values.filter((x): x is number => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

const hasValue = (day: HealthDay) =>
  Object.entries(day).some(([key, value]) => key !== "date" && value != null);

function healthAverages(health: HealthDay[]) {
  const avg = (f: (h: HealthDay) => number | null, digits = 1) => {
    const x = average(health.map(f));
    return x == null ? null : round(x, digits);
  };
  return {
    rhr: avg((h) => h.rhr),
    hrv: avg((h) => h.hrv),
    sleepHours: avg((h) => (h.sleep == null ? null : h.sleep / 3600)),
    bbWake: avg((h) => h.bbWake),
  };
}

/** The data prompt: sections with a heading line and compact JSON */
export function buildPrompt(input: Input): string {
  const { today, coach, plan } = input;
  const eightWeeksAgo = addDays(today, -56);
  const fourWeeksAgo = addDays(today, -28);
  const activities = input.activities
    .filter((a) => dayOfLocal(a.local) >= eightWeeksAgo)
    .sort((a, b) => a.local - b.local)
    .map(activityRow);
  const health8 = input.health.filter(
    (h) => h.date >= eightWeeksAgo && hasValue(h),
  );
  const health4 = health8.filter((h) => h.date >= fourWeeksAgo);
  const none = "None yet";
  const sections: [string, string][] = [
    [
      "Now",
      JSON.stringify({
        date: today,
        weekday: weekdayName(today),
        time: input.time,
      }),
    ],
    ["Plan window", JSON.stringify(planWindow(today))],
    ["Goals and notes", coach?.notes.trim() ? coach.notes.trim() : none],
    [
      "Current plan",
      plan
        ? JSON.stringify({
            madeOn: plan.basedOn.date,
            daysAgo: daysBetween(plan.basedOn.date, today),
            note: plan.note,
            phases: plan.phases,
            days: plan.days,
          })
        : none,
    ],
    ["Activities of the last 8 weeks", JSON.stringify(activities)],
    [
      "Weekly running in the last 12 months",
      JSON.stringify(weeklyRunning(input.activities, today)),
    ],
  ];
  if (health8.length > 0)
    sections.push(
      ["Health of the last 4 weeks", JSON.stringify(health4)],
      [
        "Health averages of the last 8 weeks",
        JSON.stringify(healthAverages(health8)),
      ],
    );
  return sections.map(([h, body]) => `## ${h}\n${body}`).join("\n\n") + "\n";
}

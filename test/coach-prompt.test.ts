import assert from "node:assert/strict";
import { test } from "node:test";
import type { HealthDay, PlanFile, Summary } from "../src/data-format.ts";
import { COACH_SYSTEM_PROMPT, buildPrompt } from "../server/coach-prompt.ts";

function run(id: number, day: string, dist: number): Summary {
  return {
    id,
    name: "Run",
    type: "running",
    local: Date.parse(`${day}T07:00:00Z`),
    dist,
    dur: 3000,
    mov: 3000,
    spd: dist / 3000,
    hr: 150,
    maxHr: 170,
    te: 3,
    teLabel: "TEMPO",
    load: 100,
    zones: [0, 600, 1200, 600, 600, 0, 0],
  } as unknown as Summary;
}

function hd(date: string): HealthDay {
  return { date, rhr: 46, sleep: 25200, bbWake: 70, hrv: 60 } as HealthDay;
}

test("buildPrompt includes the notes and the window", () => {
  const p = buildPrompt({
    today: "2026-12-08",
    time: "08:15",
    coach: { version: 1, notes: "Sub-20 5K by June 2027", updated: "" },
    plan: null,
    activities: [],
    health: [],
  });
  assert.match(p, /Sub-20 5K by June 2027/);
  assert.match(p, /2026-11-30/);
  assert.match(p, /2027-01-03/);
});

test("only the last 8 weeks of activities are listed, but 12 months of weekly running", () => {
  const p = buildPrompt({
    today: "2026-12-08",
    time: "08:15",
    coach: null,
    plan: null,
    health: [],
    activities: [
      run(1, "2026-12-06", 14000),
      run(2, "2026-10-01", 10000),
      run(3, "2026-03-02", 8000),
    ],
  });
  assert.match(p, /"id":1/);
  assert.doesNotMatch(p, /"id":2/);
  assert.match(p, /"monday":"2026-03-02","km":8/);
});

test("health is limited to the last 4 weeks", () => {
  const p = buildPrompt({
    today: "2026-12-08",
    time: "08:15",
    coach: null,
    plan: null,
    activities: [],
    health: [hd("2026-11-01"), hd("2026-12-01")],
  });
  assert.match(p, /2026-12-01/);
  assert.doesNotMatch(p, /"date":"2026-11-01"/);
});

test("health sections are left out when there is no health data", () => {
  const promptWith = (health: HealthDay[]) =>
    buildPrompt({
      today: "2026-12-08",
      time: "08:15",
      coach: null,
      plan: null,
      activities: [],
      health,
    });
  assert.doesNotMatch(promptWith([]), /## Health/);
  const withHealth = promptWith([hd("2026-12-01")]);
  assert.match(withHealth, /## Health of the last 4 weeks/);
  assert.match(withHealth, /## Health averages of the last 8 weeks/);
});

test("activity rows have pace and zone minutes", () => {
  const p = buildPrompt({
    today: "2026-12-08",
    time: "08:15",
    coach: null,
    plan: null,
    health: [],
    activities: [run(1, "2026-12-06", 10000)],
  });
  assert.match(p, /"pace":"5:00\/km"/);
  assert.match(p, /"zones":\[0,10,20,10,10,0,0\]/);
});

test("the system prompt has no em dash and names no goals", () => {
  assert.ok(!COACH_SYSTEM_PROMPT.includes(String.fromCharCode(0x2014)));
  assert.doesNotMatch(COACH_SYSTEM_PROMPT, /sub-20|ultra/i);
});

test("the system prompt says health data may be missing", () => {
  assert.match(COACH_SYSTEM_PROMPT, /Health data may be missing/);
});

test("the system prompt states the window and format rules", () => {
  assert.match(COACH_SYSTEM_PROMPT, /plan window/);
  assert.match(COACH_SYSTEM_PROMPT, /5 calendar weeks/);
  assert.doesNotMatch(COACH_SYSTEM_PROMPT, /4-week/);
  assert.match(COACH_SYSTEM_PROMPT, /YYYY-MM-DD/);
  assert.match(COACH_SYSTEM_PROMPT, /unique across the whole plan/);
  assert.match(COACH_SYSTEM_PROMPT, /status null and movedTo null/);
  assert.match(COACH_SYSTEM_PROMPT, /0 to 600/);
  assert.match(COACH_SYSTEM_PROMPT, /0 to 200/);
  assert.match(COACH_SYSTEM_PROMPT, /run, bike, swim, hike, strength, other/);
});

test("the system prompt handles a missing plan and keeps past sessions", () => {
  assert.match(
    COACH_SYSTEM_PROMPT,
    /If there is no current plan, leave the days before today without sessions/,
  );
  assert.match(COACH_SYSTEM_PROMPT, /keep its id and its day exactly/);
});

test("the system prompt explains the units", () => {
  assert.match(COACH_SYSTEM_PROMPT, /7 values in minutes/);
  assert.match(COACH_SYSTEM_PROMPT, /sleep is in seconds and hrv is in ms/);
});

test("a session today is done when a matching activity exists", () => {
  assert.doesNotMatch(COACH_SYSTEM_PROMPT, /today or later have status null/);
  assert.match(
    COACH_SYSTEM_PROMPT,
    /Sessions after today have status null and movedTo null/,
  );
  assert.match(
    COACH_SYSTEM_PROMPT,
    /A session today is "done" when a matching activity exists/,
  );
});

test("the system prompt asks for zones or paces as the intensity", () => {
  assert.match(COACH_SYSTEM_PROMPT, /Z1 to Z5/);
  assert.match(COACH_SYSTEM_PROMPT, /"Z4, 4:10-4:15\/km"/);
  assert.match(COACH_SYSTEM_PROMPT, /"RPE 6\/10"/);
});

test("the prompt has the weekday, the time and how old the plan is", () => {
  const p = buildPrompt({
    today: "2026-12-08",
    time: "21:40",
    coach: null,
    plan: {
      version: 1,
      generated: "2026-12-05T07:00:00.000Z",
      basedOn: {
        date: "2026-12-05",
        activityId: null,
        healthDate: null,
        notesUpdated: null,
      },
      note: { title: "Base", text: "" },
      phases: [],
      days: [],
      changed: [],
    } as unknown as PlanFile,
    activities: [],
    health: [],
  });
  assert.match(
    p,
    /## Now\n\{"date":"2026-12-08","weekday":"Tuesday","time":"21:40"\}/,
  );
  assert.match(p, /"madeOn":"2026-12-05","daysAgo":3/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chartsWithData,
  healthSeries,
  healthTiles,
  trainingLoad,
} from "../src/coach/health.ts";
import { addDays, type Day } from "../src/days.ts";
import type { HealthDay } from "../src/data-format.ts";
import type { Activity } from "../src/types.ts";

const TODAY = "2026-12-08";

function load(day: Day, n: number | null): Activity {
  return {
    id: 1,
    source: "garmin",
    name: "x",
    type: "running",
    sport: "run",
    start: 0,
    localStart: new Date(`${day}T08:00:00Z`),
    year: 2026,
    location: null,
    searchText: "",
    distance: null,
    duration: null,
    activeTime: null,
    elapsedTime: null,
    avgSpeed: null,
    maxSpeed: null,
    avgHr: null,
    maxHr: null,
    ascent: null,
    descent: null,
    calories: null,
    avgCadence: null,
    avgPower: null,
    normPower: null,
    aerobicEffect: null,
    anaerobicEffect: null,
    trainingEffectLabel: null,
    trainingLoad: n,
    vo2max: null,
    steps: null,
    hrZoneSeconds: null,
    isPr: false,
    bestEfforts: null,
    hasRecording: false,
  };
}

function hd(date: Day, over: Partial<HealthDay> = {}): HealthDay {
  return {
    date,
    rhr: null,
    rhr7: null,
    sleep: null,
    stress: null,
    bbWake: null,
    bbHigh: null,
    bbLow: null,
    spo2: null,
    resp: null,
    hrv: null,
    hrvWeek: null,
    hrvLow: null,
    hrvHigh: null,
    hrvStatus: null,
    vo2Run: null,
    vo2Bike: null,
    ...over,
  };
}

function fourWeeks(opts: {
  rhr?: number;
  sleep?: number;
  last?: Partial<HealthDay>;
}): HealthDay[] {
  return Array.from({ length: 28 }, (_, i) => {
    const date = addDays(TODAY, i - 27);
    const base = hd(date, { rhr: opts.rhr ?? null, sleep: opts.sleep ?? null });
    return i === 27 ? { ...base, ...opts.last } : base;
  });
}

function tileOf(tiles: ReturnType<typeof healthTiles>, key: string) {
  const t = tiles.find((t) => t.key === key);
  assert.ok(t);
  return t;
}

test("trainingLoad", () => {
  const acts = [
    load("2026-12-06", 243),
    load("2026-12-04", 150),
    load("2026-11-20", 200),
  ];
  assert.deepEqual(trainingLoad(acts, "2026-12-08"), {
    acute: 393,
    chronicWeekly: 148.25,
  });
});

test("tiles from typical data", () => {
  const tiles = healthTiles(
    fourWeeks({
      rhr: 49,
      last: {
        rhr: 47,
        hrv: 64,
        hrvStatus: "BALANCED",
        hrvLow: 56,
        hrvHigh: 70,
      },
    }),
    [],
    "2026-12-08",
  );
  const rhr = tiles.find((t) => t.key === "rhr")!;
  assert.equal(rhr.value, "47");
  assert.equal(rhr.note, "↓ 2 vs 4 wk avg");
  assert.equal(rhr.trend, "good");
  assert.equal(
    tiles.find((t) => t.key === "hrv")!.note,
    "Balanced · base 56-70",
  );
});

test("tiles without a value are left out", () => {
  assert.deepEqual(healthTiles([], [], TODAY), []);
  const onlyLoad = healthTiles([], [load(TODAY, 80)], TODAY);
  assert.deepEqual(
    onlyLoad.map((t) => t.key),
    ["load"],
  );
  const days = [hd(TODAY, { rhr: 46 })];
  assert.deepEqual(
    healthTiles(days, [], TODAY).map((t) => t.key),
    ["rhr"],
  );
  assert.deepEqual(
    healthTiles(days, [load(TODAY, 80)], TODAY).map((t) => t.key),
    ["rhr", "load"],
  );
});

test("a chart has data when its series has a value or an activity has load", () => {
  const charts = (days: HealthDay[], acts: Activity[]) =>
    chartsWithData(healthSeries(days, acts, TODAY, "8w"), acts);
  assert.deepEqual(charts([], []), {
    rhr: false,
    hrv: false,
    sleep: false,
    load: false,
  });
  assert.deepEqual(charts([hd(TODAY, { rhr: 46 })], []), {
    rhr: true,
    hrv: false,
    sleep: false,
    load: false,
  });
  assert.deepEqual(charts([hd(TODAY, { hrv: 60, sleep: 25200 })], []), {
    rhr: false,
    hrv: true,
    sleep: true,
    load: false,
  });
  assert.equal(charts([], [load(TODAY, 80)]).load, true);
  assert.equal(charts([], [load(TODAY, null)]).load, false);
});

test("healthSeries keeps gaps as null and covers the range", () => {
  const s = healthSeries(
    [hd("2026-12-01", { rhr: 47 }), hd("2026-12-03", { rhr: 48 })],
    [],
    "2026-12-08",
    "8w",
  );
  assert.equal(s.dates.length, 56);
  assert.equal(s.dates.at(-1), "2026-12-08");
  assert.equal(s.rhr[s.dates.indexOf("2026-12-02")], null);
});

test("latest looks back from an empty today", () => {
  const days = fourWeeks({ rhr: 49 });
  days[27] = hd(TODAY);
  days[26] = hd("2026-12-07", { rhr: 46 });
  const rhr = tileOf(healthTiles(days, [], TODAY), "rhr");
  assert.equal(rhr.value, "46");
  assert.equal(rhr.note, "↓ 3 vs 4 wk avg");
});

test("a value older than 3 days is not latest", () => {
  const days = [hd("2026-12-05", { rhr: 46 }), hd(TODAY)];
  assert.deepEqual(healthTiles(days, [], TODAY), []);
});

test("steady is decided on the raw difference", () => {
  const note = (older: number, latest: number) =>
    tileOf(
      healthTiles(
        [hd("2026-12-01", { bbWake: older }), hd(TODAY, { bbWake: latest })],
        [],
        TODAY,
      ),
      "bbWake",
    ).note;
  assert.equal(note(50, 51.4), "→ steady");
  assert.equal(note(51.4, 50), "→ steady");
  assert.equal(note(50, 52.8), "↑ 1 vs 4 wk avg");
  assert.equal(note(52.8, 50), "↓ 1 vs 4 wk avg");
});

test("hrv with another status than balanced is bad", () => {
  const tiles = healthTiles(
    fourWeeks({ last: { hrv: 40, hrvStatus: "LOW", hrvLow: 56 } }),
    [],
    TODAY,
  );
  const hrv = tileOf(tiles, "hrv");
  assert.equal(hrv.note, "Low");
  assert.equal(hrv.trend, "bad");
});

test("sleep is shown as h:mm against the 28 day average", () => {
  const days = fourWeeks({ sleep: 7 * 3600 });
  for (const d of days.slice(-7)) d.sleep = 7 * 3600 + 42 * 60;
  const sleep = tileOf(healthTiles(days, [], TODAY), "sleep");
  assert.equal(sleep.value, "7:42");
  assert.equal(sleep.note, "↑ 32 min vs 4 wk avg");
  assert.equal(sleep.trend, "good");
});

test("sleep of 0 is a night without data, not a night without sleep", () => {
  const days = fourWeeks({ sleep: 7 * 3600 });
  days[27].sleep = 0;
  days[20].sleep = 0;
  const sleep = tileOf(healthTiles(days, [], TODAY), "sleep");
  assert.equal(sleep.value, "7:00");
  assert.equal(sleep.note, "→ steady");
  const series = healthSeries(days, [], TODAY, "8w");
  assert.equal(series.sleepHours.at(-1), null);
  assert.equal(series.sleepHours.at(-2), 7);
});

test("vo2max compares with the value 4 weeks ago", () => {
  const days = [
    hd("2026-11-05", { vo2Run: 52 }),
    hd("2026-12-01", { vo2Run: 53 }),
  ];
  const vo2 = tileOf(healthTiles(days, [], TODAY), "vo2Run");
  assert.equal(vo2.value, "53");
  assert.equal(vo2.note, "↑ 1 vs 4 wk ago");
  assert.equal(vo2.trend, "good");
});

test("load ratio zones", () => {
  const inRange = tileOf(
    healthTiles([], [load(TODAY, 112), load("2026-11-28", 288)], TODAY),
    "load",
  );
  assert.equal(inRange.value, "112");
  assert.equal(inRange.unit, "/ 100");
  assert.equal(inRange.note, "ratio 1.12 · in range");
  assert.equal(inRange.trend, "good");
  const high = tileOf(
    healthTiles([], [load(TODAY, 200), load("2026-11-28", 200)], TODAY),
    "load",
  );
  assert.equal(high.note, "ratio 2.00 · high");
  assert.equal(high.trend, "bad");
});

test("the load zone follows the printed ratio", () => {
  const justAbove = tileOf(
    healthTiles([], [load(TODAY, 163), load("2026-11-28", 337)], TODAY),
    "load",
  );
  assert.equal(justAbove.note, "ratio 1.30 · in range");
  assert.equal(justAbove.trend, "good");
  const justBelow = tileOf(
    healthTiles([], [load(TODAY, 199), load("2026-11-28", 801)], TODAY),
    "load",
  );
  assert.equal(justBelow.note, "ratio 0.80 · in range");
  assert.equal(justBelow.trend, "good");
});

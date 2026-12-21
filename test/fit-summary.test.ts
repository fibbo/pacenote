import assert from "node:assert/strict";
import { test } from "node:test";
import { SPORTS } from "../src/sports.ts";
import { scanFit } from "../server/fit-scan.ts";
import { FIT_TYPES, fitType, summariesFromFit } from "../server/fit-summary.ts";
import { fitFile } from "./fit-fixture.ts";

const start = Date.UTC(2026, 11, 7, 6);

function summaries(o: Parameters<typeof fitFile>[0]) {
  const scan = scanFit(fitFile(o));
  assert.ok(scan);
  return summariesFromFit(scan, "file", null);
}

test("fitType maps sport and sub sport to a Garmin type", () => {
  assert.equal(fitType("running", "trail"), "trail_running");
  assert.equal(fitType("cycling", "indoorCycling"), "indoor_cycling");
  assert.equal(fitType("swimming", null), "swimming");
  assert.equal(fitType("training", "strengthTraining"), "strength_training");
  assert.equal(fitType("golf", null), "other");
  assert.equal(fitType(null, null), "other");
});

test("every type fitType returns is listed in src/sports.ts", () => {
  const listed = new Set(SPORTS.flatMap((s) => s.garminTypes));
  // A transition is the changeover of a multisport activity, not a workout
  const unlisted = [...FIT_TYPES].filter((t) => !listed.has(t));
  assert.deepEqual(unlisted, ["transition"]);
});

test("a file with records but no session gives no summaries", () => {
  assert.deepEqual(
    summaries({ start, samples: [[0, 0]], noSession: true }),
    [],
  );
});

test("a running session becomes a summary", () => {
  const [s, ...rest] = summaries({
    start,
    samples: [[0, 0]],
    sessions: [[0, 3060]],
    sport: "running",
    localOffsetS: 3600,
    session: {
      totalDistance: 10000,
      totalTimerTime: 3000,
      avgHeartRate: 150,
      avgCadence: 85,
      avgFractionalCadence: 0.5,
      enhancedAvgSpeed: 3.333,
    },
  });
  assert.equal(rest.length, 0);
  assert.equal(s.id, start);
  assert.equal(s.start, start);
  assert.equal(s.local, start + 3600_000);
  assert.equal(s.type, "running");
  assert.equal(s.dist, 10000);
  assert.equal(s.dur, 3000);
  assert.equal(s.elapsed, 3060);
  assert.equal(s.hr, 150);
  assert.equal(s.cad, 171);
  assert.equal(s.spd, 3.333);
  assert.equal(s.load, null);
  assert.equal(s.te, null);
  assert.equal(s.source, "file");
  assert.deepEqual(s.sourceIds, {});
});

test("cycling cadence is not doubled", () => {
  const [s] = summaries({
    start,
    samples: [[0, 0]],
    sport: "cycling",
    session: { avgCadence: 90 },
  });
  assert.equal(s.cad, 90);
});

test("without an activity message, local time uses this computer's offset", () => {
  const zone = process.env.TZ;
  process.env.TZ = "Europe/Zurich";
  try {
    const [s] = summaries({ start, samples: [[0, 0]] });
    assert.equal(s.local, start + 3600_000);
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test("each session gives a summary", () => {
  const list = summaries({
    start,
    samples: [[0, 0]],
    sessions: [
      [0, 600],
      [700, 1800],
    ],
  });
  assert.equal(list.length, 2);
  assert.equal(list[1].id - list[0].id, 700_000);
});

test("a Polar summary keeps the Polar id", () => {
  const scan = scanFit(fitFile({ start, samples: [[0, 0]] }));
  assert.ok(scan);
  const [s] = summariesFromFit(scan, "polar", "2AC312F");
  assert.equal(s.source, "polar");
  assert.deepEqual(s.sourceIds, { polar: "2AC312F" });
});

test("a missing value is null", () => {
  const [s] = summaries({ start, samples: [[0, 0]] });
  assert.equal(s.dist, null);
});

test("moving time falls back to timer time and speed to avgSpeed", () => {
  const [s] = summaries({
    start,
    samples: [[0, 0]],
    session: { totalTimerTime: 1200.04, avgSpeed: 2.5 },
  });
  assert.equal(s.mov, 1200);
  assert.equal(s.spd, 2.5);
});

test("the start position is in degrees", () => {
  const [s] = summaries({
    start,
    samples: [[0, 0]],
    session: { startPositionLat: 2 ** 30, startPositionLong: -(2 ** 29) },
  });
  assert.equal(s.lat, 90);
  assert.equal(s.lon, -45);
});

test("cadence is doubled on trail runs and hikes", () => {
  for (const [sport, subSport] of [
    ["running", "trail"],
    ["hiking", undefined],
  ]) {
    const [s] = summaries({
      start,
      samples: [[0, 0]],
      sport,
      subSport,
      session: { avgCadence: 60 },
    });
    assert.equal(s.cad, 120);
  }
});

test("a field that is not a finite number is null", () => {
  const scan = scanFit(fitFile({ start, samples: [[0, 0]] }));
  assert.ok(scan);
  scan.sessions[0].values = { totalDistance: NaN, avgHeartRate: "150" };
  const [s] = summariesFromFit(scan, "file", null);
  assert.equal(s.dist, null);
  assert.equal(s.hr, null);
});

import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { Summary, SyncEvent } from "../src/data-format.ts";
import {
  fillBestEfforts,
  fitPath,
  readIndex,
  saveFit,
  writeIndex,
} from "../server/data-dir.ts";
import { scanFit } from "../server/fit-scan.ts";
import { syncWith } from "../server/sync.ts";
import { fitFile } from "./fit-fixture.ts";

const start = Date.UTC(2026, 11, 7, 6);
let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "best-test-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Samples every second at `speed` m/s for `metres` m, from `from` s and `fromMetres` m */
function steady(speed: number, metres: number, from = 0, fromMetres = 0) {
  const out: [number, number][] = [];
  for (let s = 0; s * speed <= metres; s++)
    out.push([from + s, fromMetres + s * speed]);
  return out;
}

const summary = (o: Partial<Summary> = {}) =>
  ({
    id: 1,
    source: "garmin",
    sourceIds: { garmin: "1" },
    type: "running",
    start,
    elapsed: null,
    dur: null,
    ...o,
  }) as Summary;

/** The stored times, for an activity whose best efforts are current */
function times(a: Summary) {
  assert.ok(a.best && !Array.isArray(a.best), JSON.stringify(a.best));
  return a.best.times;
}

function store(activity: Summary, data: Uint8Array) {
  assert.ok(saveFit(dir, activity, data, scanFit(data)));
  return activity;
}

test("saveFit stores best efforts for a GPS run", () => {
  const a = store(summary(), fitFile({ start, samples: steady(4, 6000) }));
  assert.deepEqual(a.best, {
    sport: "run",
    times: [1250, null, null, null, null],
  });
});

test("saveFit stores null for a run without GPS", () => {
  const a = store(
    summary(),
    fitFile({ start, samples: steady(4, 6000), gps: false }),
  );
  assert.deepEqual(a.best, { sport: "run", times: null });
});

test("a run session only uses its own span of a multisport file", () => {
  const bike = steady(6.5, 10000);
  const t = bike.at(-1)![0] + 1;
  const samples = [...bike, ...steady(3, 5100, t, 10000)];
  const data = fitFile({
    start,
    samples,
    sessions: [
      [0, t - 1],
      [t, samples.at(-1)![0] - t],
    ],
  });
  const runLeg = store(
    summary({
      id: 2,
      start: start + t * 1000,
      elapsed: samples.at(-1)![0] - t,
    }),
    data,
  );
  assert.ok(Math.abs(times(runLeg)![0]! - 5000 / 3) < 0.2);
});

test("a run with no duration only uses its own session, not the bike leg after it", () => {
  const runLeg = steady(3, 5100);
  const t = runLeg.at(-1)![0] + 1;
  const samples = [...runLeg, ...steady(5.5, 6000, t, 5100)];
  const data = fitFile({
    start,
    samples,
    sessions: [
      [0, t - 1],
      [t, samples.at(-1)![0] - t],
    ],
  });
  const a = store(summary({ elapsed: null, dur: null }), data);
  assert.ok(Math.abs(times(a)![0]! - 5000 / 3) < 0.2);
});

test("fillBestEfforts fills activities that have a recording and no best, and skips them next time", () => {
  mkdirSync(join(dir, "fit"));
  writeFileSync(fitPath(dir, 1), fitFile({ start, samples: steady(4, 6000) }));
  writeFileSync(fitPath(dir, 2), "not read");
  const activities = [
    summary({ track: true }),
    summary({ id: 2, track: true, best: { sport: "run", times: null } }),
    summary({ id: 3, track: false }),
  ];
  assert.equal(fillBestEfforts(dir, activities), 1);
  assert.equal(times(activities[0])![0], 1250);
  assert.equal(fillBestEfforts(dir, activities), 0);
});

test("sync fills best efforts for activities synced before", async () => {
  const plan = join(import.meta.dirname, "fixtures", "fake-claude-plan.ts");
  chmodSync(plan, 0o755);
  mkdirSync(join(dir, "fit"));
  writeFileSync(fitPath(dir, 1), fitFile({ start, samples: steady(4, 6000) }));
  writeIndex(dir, [summary({ name: "Run", type: "running", track: true })]);
  const events: SyncEvent[] = [];
  await syncWith(
    {
      activities: async () => [
        {
          activityId: 1,
          activityName: "Run",
          activityType: { typeKey: "running" },
          beginTimestamp: start,
          startTimeGMT: "2026-12-07 06:00:00",
          startTimeLocal: "2026-12-07 07:00:00",
          distance: 6000,
          duration: 1500,
        },
      ],
      fitFiles: async () => [],
      dailySummary: async () => ({}),
      hrvDays: async () => [],
      vo2maxDays: async () => [],
    },
    dir,
    (e) => events.push(e),
    { today: "2026-12-08", bin: plan },
  );
  assert.equal(times(readIndex(dir)[0])![0], 1250);
  assert.ok(
    events.some(
      (e) =>
        e.type === "status" &&
        e.text === "Computing best times for 1 older activity",
    ),
  );
  assert.ok(
    events.some((e) => e.type === "progress" && e.total === 1 && e.done === 1),
  );
});

test("a ride gets ride distances", () => {
  const a = store(
    summary({ type: "cycling" }),
    fitFile({ start, samples: steady(10, 25000) }),
  );
  assert.deepEqual(a.best, { sport: "bike", times: [1000, 2000, null, null] });
});

test("other sports store no times", () => {
  const a = store(
    summary({ type: "golf" }),
    fitFile({ start, samples: steady(4, 6000) }),
  );
  assert.deepEqual(a.best, { sport: "other", times: null });
});

test("older formats and a changed sport are computed again", () => {
  mkdirSync(join(dir, "fit"));
  for (const id of [1, 2, 3])
    writeFileSync(
      fitPath(dir, id),
      fitFile({ start, samples: steady(4, 6000) }),
    );
  const activities = [
    summary({ track: true, best: [1250, null, null, null, null] }),
    summary({ id: 2, track: true, best: null }),
    summary({
      id: 3,
      type: "hiking",
      track: true,
      best: { sport: "run", times: null },
    }),
  ];
  assert.equal(fillBestEfforts(dir, activities), 3);
  assert.equal(times(activities[0])![0], 1250);
  assert.deepEqual(activities[2].best, {
    sport: "hike",
    times: [1250, null, null],
  });
});

test("a broken file gets no times and the others still get theirs", () => {
  mkdirSync(join(dir, "fit"));
  writeFileSync(
    fitPath(dir, 1),
    new Uint8Array(4000).map((_, i) => (i * 37) % 256),
  );
  writeFileSync(fitPath(dir, 2), fitFile({ start, samples: steady(4, 6000) }));
  const activities = [
    summary({ track: true }),
    summary({ id: 2, track: true }),
  ];
  const progress: number[] = [];
  assert.equal(
    fillBestEfforts(dir, activities, (done) => progress.push(done)),
    2,
  );
  assert.deepEqual(activities[0].best, { sport: "run", times: null });
  assert.equal(times(activities[1])![0], 1250);
  assert.deepEqual(progress, [1, 2]);
});

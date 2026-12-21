import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, before, beforeEach, test } from "node:test";
import type { Summary, SyncEvent } from "../src/data-format.ts";
import {
  fitPath,
  readHealth,
  readIndex,
  writeIndex,
} from "../server/data-dir.ts";
import { scanFit } from "../server/fit-scan.ts";
import { type ApiActivity, HttpError } from "../server/garmin-api.ts";
import { addFitActivities } from "../server/merge.ts";
import { type SyncApi, syncWith } from "../server/sync.ts";
import { fitFile } from "./fit-fixture.ts";

const PLAN = join(import.meta.dirname, "fixtures", "fake-claude-plan.ts");
const today = "2026-12-08";

let dir: string;
before(() => chmodSync(PLAN, 0o755));
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "sync-test-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const runStart = Date.UTC(2026, 11, 7, 6);
const run: ApiActivity = {
  activityId: 1,
  activityName: "Morning run",
  activityType: { typeKey: "running" },
  beginTimestamp: runStart,
  startTimeGMT: "2026-12-07 06:00:00",
  startTimeLocal: "2026-12-07 07:00:00",
  manualActivity: true,
  distance: 8000,
  duration: 2400,
};

function fakeApi(health: "ok" | "fails"): SyncApi {
  const fail = async (): Promise<never> => {
    throw new HttpError(500, "/hrv-service/hrv/daily");
  };
  return {
    activities: async () => [run],
    fitFiles: async () => [],
    dailySummary: async () => ({ restingHeartRate: 50 }),
    hrvDays: health === "ok" ? async () => [] : fail,
    vo2maxDays: async () => [],
  };
}

async function sync(api: SyncApi) {
  const events: SyncEvent[] = [];
  await syncWith(api, dir, (e) => events.push(e), { today, bin: PLAN });
  return events;
}

const label = (e: SyncEvent) =>
  e.type === "plan" ? `plan ${e.state}` : e.type === "status" ? e.text : e.type;

test("activities are saved before the health data is loaded", async () => {
  const events = (await sync(fakeApi("ok"))).map(label);
  const saved = events.indexOf("saved");
  assert.ok(saved >= 0);
  assert.ok(saved < events.indexOf("Loading health data"));
  // Again after health, before the plan step
  const beforePlan = events.slice(0, events.indexOf("plan updating"));
  assert.equal(beforePlan.lastIndexOf("saved"), beforePlan.length - 1);
  assert.equal(beforePlan.filter((e) => e === "saved").length, 2);
  assert.equal(readIndex(dir).length, 1);
  assert.equal(readHealth(dir)?.days.at(-1)?.rhr, 50);
});

test("a health failure is reported in the done text and the plan still runs", async () => {
  const events = await sync(fakeApi("fails"));
  const last = events.at(-1);
  assert.equal(last?.type, "done");
  assert.match(
    last?.type === "done" ? last.text : "",
    /^1 new activity\. Health not updated: Garmin Connect returned HTTP 500/,
  );
  assert.ok(events.map(label).includes("plan updated"));
  assert.equal(readIndex(dir).length, 1);
});

/** A stored file activity with the same start and duration as `run` */
function storeFileRun() {
  const activities: Summary[] = [];
  const data = fitFile({
    start: runStart,
    samples: [
      [0, 0],
      [2400, 7900],
    ],
    sport: "running",
    session: { totalDistance: 7900 },
  });
  addFitActivities(dir, activities, data, scanFit(data)!, "file", null);
  assert.equal(activities[0].dist, 7900);
  writeIndex(dir, activities);
  return { activity: activities[0], data };
}

test("the Garmin copy of a file activity keeps its id and recording", async () => {
  const { activity } = storeFileRun();
  await sync(fakeApi("ok"));
  const [a, ...rest] = readIndex(dir);
  assert.equal(rest.length, 0);
  assert.equal(a.id, activity.id);
  assert.equal(a.source, "garmin");
  assert.deepEqual(a.sourceIds, { garmin: "1" });
  assert.equal(a.name, "Morning run");
  assert.equal(a.dist, 8000);
  assert.equal(a.track, true);
});

test("a matched activity without a recording downloads it with the Garmin id", async () => {
  const { activity, data } = storeFileRun();
  rmSync(fitPath(dir, activity.id));
  writeIndex(dir, [{ ...activity, track: false, gps: false }]);
  const asked: number[] = [];
  await sync({
    ...fakeApi("ok"),
    activities: async () => [{ ...run, manualActivity: false }],
    fitFiles: async (id: number) => {
      asked.push(id);
      return [new Uint8Array(data)];
    },
  });
  assert.deepEqual(asked, [1]);
  assert.ok(existsSync(fitPath(dir, activity.id)));
  const [a] = readIndex(dir);
  assert.equal(a.id, activity.id);
  assert.equal(a.track, true);
});

test("of two Garmin activities close to one file activity only one links to it", async () => {
  const { activity } = storeFileRun();
  const second = { ...run, activityId: 2, beginTimestamp: runStart + 10_000 };
  // Garmin lists the newest first
  await sync({ ...fakeApi("ok"), activities: async () => [second, run] });
  const stored = readIndex(dir);
  assert.equal(stored.length, 2);
  assert.equal(stored.filter((a) => a.id === activity.id).length, 1);
  assert.deepEqual(stored.map((a) => a.sourceIds.garmin).sort(), ["1", "2"]);
});

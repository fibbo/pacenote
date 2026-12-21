import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import {
  readCoach,
  readHealth,
  readIndex,
  readPlan,
  upgradeIndex,
  UserError,
  writeCoach,
  writeHealth,
  writePlan,
} from "../server/data-dir.ts";
import type { HealthDay, PlanFile } from "../src/data-format.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "data-dir-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const day = (date: string): HealthDay => ({
  date,
  rhr: 50,
  rhr7: 51,
  sleep: 27000,
  stress: 25,
  bbWake: 80,
  bbHigh: 90,
  bbLow: 20,
  spo2: 96,
  resp: 14,
  hrv: 60,
  hrvWeek: 58,
  hrvLow: 50,
  hrvHigh: 70,
  hrvStatus: "BALANCED",
  vo2Run: 55,
  vo2Bike: null,
});

test("missing files read as null", () => {
  assert.equal(readHealth(dir), null);
  assert.equal(readPlan(dir), null);
  assert.equal(readCoach(dir), null);
});

test("health round trip keeps the days oldest first", () => {
  writeHealth(dir, [day("2026-12-02"), day("2026-12-01")]);
  assert.deepEqual(
    readHealth(dir)!.days.map((d) => d.date),
    ["2026-12-01", "2026-12-02"],
  );
});

test("another version reads as null", () => {
  writeFileSync(join(dir, "plan.json"), JSON.stringify({ version: 99 }));
  writeFileSync(join(dir, "health.json"), JSON.stringify({ version: 99 }));
  writeFileSync(join(dir, "coach.json"), JSON.stringify({ version: 99 }));
  assert.equal(readPlan(dir), null);
  assert.equal(readHealth(dir), null);
  assert.equal(readCoach(dir), null);
});

test("a file that is not JSON reads as null", () => {
  writeFileSync(join(dir, "plan.json"), "{oops");
  writeFileSync(join(dir, "health.json"), "");
  writeFileSync(join(dir, "coach.json"), "nope");
  assert.equal(readPlan(dir), null);
  assert.equal(readHealth(dir), null);
  assert.equal(readCoach(dir), null);
});

test("writeCoach stamps the time", () => {
  const coach = writeCoach(dir, "Sub-20 5K");
  assert.equal(readCoach(dir)!.notes, "Sub-20 5K");
  assert.ok(Date.parse(coach.updated) > 0);
});

test("plan round trip", () => {
  const plan: PlanFile = {
    version: 1,
    generated: "2026-12-08T10:00:00.000Z",
    note: { title: "Title", text: "Text" },
    phases: [],
    days: [],
    basedOn: {
      date: "2026-12-08",
      activityId: null,
      healthDate: null,
      notesUpdated: null,
    },
    changed: [],
  };
  writePlan(dir, plan);
  assert.deepEqual(readPlan(dir), plan);
});

const writeIndexFile = (version: number, ids: number[]) =>
  writeFileSync(
    join(dir, "index.json"),
    JSON.stringify({
      version,
      generated: "2026-12-01T00:00:00.000Z",
      activities: ids.map((id) => ({ id, name: `Run ${id}`, start: id })),
    }),
  );

test("a version 2 index is upgraded with the Garmin source", () => {
  writeIndexFile(2, [25383655173, 7]);
  const activities = readIndex(dir);
  assert.deepEqual(activities, [
    {
      id: 25383655173,
      name: "Run 25383655173",
      start: 25383655173,
      source: "garmin",
      sourceIds: { garmin: "25383655173" },
    },
    {
      id: 7,
      name: "Run 7",
      start: 7,
      source: "garmin",
      sourceIds: { garmin: "7" },
    },
  ]);
  const onDisk = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
  assert.equal(onDisk.version, 3);
});

test("upgradeIndex writes once, and not for an empty folder", () => {
  assert.equal(upgradeIndex(dir), false);
  writeIndexFile(2, [1]);
  assert.equal(upgradeIndex(dir), true);
  assert.equal(upgradeIndex(dir), false);
});

test("an unreadable index is a UserError and stays as it is", () => {
  writeFileSync(join(dir, "index.json"), "{");
  assert.throws(() => upgradeIndex(dir), UserError);
  assert.equal(readFileSync(join(dir, "index.json"), "utf8"), "{");
});

test("a version 1 index is refused", () => {
  writeIndexFile(1, [1]);
  assert.throws(() => readIndex(dir), UserError);
});

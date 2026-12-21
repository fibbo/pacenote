import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { Summary } from "../src/data-format.ts";
import { fitPath, saveFit } from "../server/data-dir.ts";
import { scanFit } from "../server/fit-scan.ts";
import { addFitActivities, findStored, freeId } from "../server/merge.ts";
import { fitFile } from "./fit-fixture.ts";

const start = Date.UTC(2026, 11, 7, 6);

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "merge-test-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const garmin = (o: Partial<Summary> = {}) =>
  ({
    id: 1,
    source: "garmin",
    sourceIds: { garmin: "1" },
    name: "Morning run",
    type: "running",
    start,
    elapsed: 3600,
    dur: 3600,
    dist: 10000,
    track: false,
    gps: false,
    ...o,
  }) as Summary;

/** A run file with one sample per minute */
const run = (seconds: number) =>
  fitFile({
    start,
    samples: Array.from({ length: seconds / 60 + 1 }, (_, i) => [
      i * 60,
      i * 150,
    ]),
    sport: "running",
  });

test("findStored finds an activity by its id from the source", () => {
  const stored = garmin();
  assert.equal(
    findStored([stored], "garmin", "1", start + 3600_000, 3600),
    stored,
  );
});

test("findStored matches a copy that starts and lasts about the same", () => {
  const stored = garmin();
  assert.equal(
    findStored([stored], "file", null, start + 20_000, 3610),
    stored,
  );
  assert.equal(findStored([stored], "file", null, start + 20_000, 3670), null);
});

test("findStored keeps a short and a long activity apart", () => {
  assert.equal(findStored([garmin()], "file", null, start, 300), null);
});

test("findStored never matches an activity with another id from the source", () => {
  assert.equal(findStored([garmin()], "garmin", "2", start, 3600), null);
});

test("freeId takes the next number when the start is taken", () => {
  assert.equal(freeId([garmin({ id: start })], start), start + 1);
  assert.equal(freeId([garmin()], start), start);
});

test("a new file becomes an activity with its start as id", () => {
  const activities: Summary[] = [];
  const { added, known } = addFitActivities(
    dir,
    activities,
    run(600),
    "file",
    null,
  );
  assert.equal(added.length, 1);
  assert.equal(known.length, 0);
  assert.deepEqual(activities, added);
  const [a] = added;
  assert.equal(a.id, start);
  assert.equal(a.source, "file");
  assert.equal(a.track, true);
  assert.ok(existsSync(fitPath(dir, start)));
});

test("the same file again is known and adds nothing", () => {
  const activities: Summary[] = [];
  addFitActivities(dir, activities, run(600), "file", null);
  const { added, known } = addFitActivities(
    dir,
    activities,
    run(600),
    "file",
    null,
  );
  assert.equal(added.length, 0);
  assert.deepEqual(known, activities);
  assert.equal(activities.length, 1);
});

test("a Polar copy of a recorded Garmin activity only adds its id", () => {
  const stored = garmin();
  const data = run(3600);
  assert.ok(saveFit(dir, stored, data, scanFit(data)));
  const before = { ...stored, sourceIds: { ...stored.sourceIds } };
  const mtime = statSync(fitPath(dir, 1)).mtimeMs;
  const { added, known } = addFitActivities(dir, [stored], data, "polar", "p1");
  assert.equal(added.length, 0);
  assert.deepEqual(known, [stored]);
  assert.deepEqual(stored, {
    ...before,
    sourceIds: { garmin: "1", polar: "p1" },
  });
  assert.equal(statSync(fitPath(dir, 1)).mtimeMs, mtime);
});

test("a Polar copy of an activity without a recording stores it under the stored id", () => {
  const stored = garmin();
  addFitActivities(dir, [stored], run(3600), "polar", "p1");
  assert.equal(stored.track, true);
  assert.ok(existsSync(fitPath(dir, 1)));
  assert.ok(!existsSync(fitPath(dir, start)));
});

test("each session of a multisport Polar file gets its own id", () => {
  const data = fitFile({
    start,
    samples: [
      [0, 0],
      [600, 1500],
      [1800, 6000],
    ],
    sessions: [
      [0, 600],
      [600, 1200],
    ],
  });
  const activities: Summary[] = [];
  const first = addFitActivities(dir, activities, data, "polar", "p");
  assert.deepEqual(
    first.added.map((a) => a.sourceIds.polar),
    ["p:0", "p:1"],
  );
  const again = addFitActivities(dir, activities, data, "polar", "p");
  assert.equal(again.added.length, 0);
  assert.deepEqual(again.known, first.added);
});

test("a file that can't be read adds nothing", () => {
  const activities = [garmin()];
  assert.deepEqual(
    addFitActivities(dir, activities, new Uint8Array([1, 2, 3]), "file", null),
    { added: [], known: [] },
  );
  assert.equal(activities.length, 1);
});

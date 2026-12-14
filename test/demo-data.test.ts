import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { Decoder, Stream } from "@garmin/fitsdk";
import {
  fitPath,
  readCoach,
  readHealth,
  readIndex,
  readPlan,
  readWorkouts,
} from "../server/data-dir.ts";
import { writeDemoData } from "../server/demo-data.ts";
import { checkDraft, planWindow } from "../server/plan-check.ts";
import { isCurrentBest, recordingMismatch } from "../src/data-format.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "demo-data-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

for (const today of ["2026-12-14", "2027-03-11"]) {
  test(`demo data for ${today} reads back like real data`, () => {
    const { activityIds } = writeDemoData(dir, today);

    const activities = readIndex(dir);
    assert.deepEqual(
      activities.map((a) => a.id).sort((a, b) => a - b),
      [...activityIds].sort((a, b) => a - b),
    );
    assert.ok(activities.length > 200);
    assert.ok(readHealth(dir)!.days.at(-1)!.date === today);
    assert.ok(readCoach(dir)!.notes.startsWith("Goal: half marathon"));
    assert.deepEqual(readWorkouts(dir)!.sessions, {});

    const plan = readPlan(dir)!;
    const { start, end } = planWindow(today);
    assert.equal(plan.days[0].date, start);
    assert.equal(plan.days.at(-1)!.date, end);
    assert.doesNotThrow(() =>
      checkDraft(plan, { today, activityIds: new Set(activityIds) }),
    );
    const past = plan.days
      .filter((day) => day.date < today)
      .flatMap((day) => day.sessions);
    assert.ok(past.every((session) => session.status !== null));
    assert.ok(past.some((session) => session.status === "missed"));
    const future = plan.days
      .filter((day) => day.date >= today)
      .flatMap((day) => day.sessions);
    assert.ok(future.every((session) => session.status === null));
  });
}

test("the recorded run decodes and fits its summary", () => {
  const { recordedId } = writeDemoData(dir, "2026-12-14");
  const activity = readIndex(dir).find((a) => a.id === recordedId)!;
  assert.equal(activity.track, true);
  assert.equal(activity.gps, true);

  const bytes = readFileSync(fitPath(dir, recordedId));
  const { messages, errors } = new Decoder(
    Stream.fromByteArray([...bytes]),
  ).read();
  assert.deepEqual(errors, []);
  const records = messages.recordMesgs!;
  assert.ok(records.every((r) => r.positionLat != null && r.heartRate != null));
  assert.equal(messages.lapMesgs!.length, 12);
  assert.equal(messages.timeInZoneMesgs![0].timeInHrZone!.length, 7);

  const session = messages.sessionMesgs![0];
  assert.ok(
    recordingMismatch(
      activity.start,
      activity.dur!,
      (session.startTime as Date).getTime(),
      session.totalElapsedTime!,
    ) < 1,
  );
  assert.ok(isCurrentBest(activity.best, "run"));
  assert.ok(activity.best.times![0]! > 0);
});

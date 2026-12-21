import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addDays,
  dayOfLocal,
  daysBetween,
  mondayOf,
  msUntilNextDay,
  timeLocal,
  todayLocal,
  weekdayName,
} from "../src/days.ts";

test("addDays crosses months and years", () => {
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
  assert.equal(addDays("2027-03-01", -1), "2027-02-28");
});

test("mondayOf", () => {
  assert.equal(mondayOf("2026-12-08"), "2026-12-07");
  assert.equal(mondayOf("2026-12-13"), "2026-12-07");
  assert.equal(mondayOf("2026-12-07"), "2026-12-07");
});

test("dayOfLocal reads the wall clock stored as UTC", () => {
  assert.equal(dayOfLocal(Date.UTC(2026, 11, 6, 23, 30)), "2026-12-06");
  assert.equal(dayOfLocal(Date.UTC(2026, 11, 7, 0, 10)), "2026-12-07");
});

test("todayLocal uses local time", () => {
  assert.equal(todayLocal(new Date(2026, 11, 8, 23, 59)), "2026-12-08");
});

test("daysBetween", () => {
  assert.equal(daysBetween("2026-11-30", "2027-01-03"), 34);
});

test("msUntilNextDay counts to the next local midnight", () => {
  assert.equal(msUntilNextDay(new Date(2026, 11, 21, 23, 59, 30)), 30_000);
  assert.equal(msUntilNextDay(new Date(2026, 11, 31, 12)), 12 * 3_600_000);
});

test("timeLocal and weekdayName", () => {
  assert.equal(timeLocal(new Date(2026, 11, 21, 7, 5)), "07:05");
  assert.equal(weekdayName("2026-12-21"), "Monday");
  assert.equal(weekdayName("2026-12-27"), "Sunday");
});

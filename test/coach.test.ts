import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, before, beforeEach, test } from "node:test";
import {
  DATA_VERSION,
  HEALTH_VERSION,
  PLAN_VERSION,
  type HealthDay,
  type Summary,
  type SyncEvent,
} from "../src/data-format.ts";
import { runPlanStep } from "../server/coach.ts";
import { readPlan } from "../server/data-dir.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const PLAN = join(fixtures, "fake-claude-plan.ts");
const OK = join(fixtures, "fake-claude-ok.ts");
const LOGGED_OUT = join(fixtures, "fake-claude-logged-out.ts");
const today = "2026-12-08";

let dir: string;

before(() => {
  for (const f of [PLAN, OK, LOGGED_OUT]) chmodSync(f, 0o755);
});
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "coach-test-"));
  const run = (id: number, day: number) =>
    ({
      id,
      source: "garmin",
      sourceIds: { garmin: String(id) },
      name: "Run",
      type: "running",
      start: Date.UTC(2026, 11, day, 6),
      local: Date.UTC(2026, 11, day, 7),
      dist: 8000,
      dur: 2400,
    }) as Summary;
  writeFileSync(
    join(dir, "index.json"),
    JSON.stringify({
      version: DATA_VERSION,
      generated: "",
      activities: [run(3, 6), run(2, 3), run(1, 1)],
    }),
  );
  const day = (date: string, rhr: number | null) =>
    ({ date, rhr, hrv: null, sleep: null }) as HealthDay;
  writeFileSync(
    join(dir, "health.json"),
    JSON.stringify({
      version: HEALTH_VERSION,
      generated: "",
      days: [day("2026-12-06", 50), day("2026-12-07", 51), day(today, null)],
    }),
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const step = (o: { force: boolean; bin: string }, events: SyncEvent[] = []) =>
  runPlanStep(dir, (e) => events.push(e), { today, ...o });

test("writes a plan and reports it", async () => {
  const events: SyncEvent[] = [];
  assert.equal(await step({ force: false, bin: PLAN }, events), "updated");
  const plan = readPlan(dir)!;
  assert.equal(plan.days.length, 35);
  assert.equal(plan.basedOn.date, today);
  assert.equal(plan.basedOn.activityId, 3);
  assert.equal(plan.basedOn.healthDate, "2026-12-07");
  assert.deepEqual(
    events.map((e) => (e.type === "plan" ? e.state : e.type)),
    ["updating", "saved", "updated"],
  );
});

test("does nothing when nothing changed", async () => {
  await step({ force: false, bin: PLAN });
  assert.equal(await step({ force: false, bin: PLAN }), "unchanged");
});

test("reports unchanged when Claude keeps every session, and still saves its note", async () => {
  await step({ force: false, bin: PLAN });
  const old = readPlan(dir)!;
  writeFileSync(
    join(dir, "plan.json"),
    JSON.stringify({
      ...old,
      generated: "2026-12-07T06:00:00.000Z",
      note: { title: "Old note", text: "Old text" },
    }),
  );
  const events: SyncEvent[] = [];
  assert.equal(await step({ force: true, bin: PLAN }, events), "unchanged");
  assert.deepEqual(events.at(-1), {
    type: "plan",
    state: "unchanged",
    text: "Steady base",
  });
  assert.ok(events.some((e) => e.type === "saved"));
  const plan = readPlan(dir)!;
  assert.equal(plan.note.title, "Steady base");
  assert.notEqual(plan.generated, "2026-12-07T06:00:00.000Z");
  assert.deepEqual(plan.changed, []);
});

test("reports updated when a session from today on is removed", async () => {
  await step({ force: false, bin: PLAN });
  const old = readPlan(dir)!;
  const extra = { ...old.days[8].sessions[0], id: "gone" };
  old.days[9].sessions.push(extra);
  writeFileSync(join(dir, "plan.json"), JSON.stringify(old));
  assert.equal(await step({ force: true, bin: PLAN }), "updated");
});

test("keeps the old plan when Claude fails", async () => {
  await step({ force: false, bin: PLAN });
  const before = readFileSync(join(dir, "plan.json"), "utf8");
  const events: SyncEvent[] = [];
  assert.equal(await step({ force: true, bin: LOGGED_OUT }, events), "failed");
  assert.equal(readFileSync(join(dir, "plan.json"), "utf8"), before);
  assert.match(JSON.stringify(events.at(-1)), /Not logged in/);
});

test("keeps the old plan when the draft is invalid", async () => {
  assert.equal(await step({ force: true, bin: OK }), "failed");
  assert.equal(readPlan(dir), null);
});

test("reports a failed step when the plan cannot be written", async (t) => {
  t.mock.method(console, "error", () => {});
  chmodSync(dir, 0o555);
  const events: SyncEvent[] = [];
  try {
    assert.equal(await step({ force: true, bin: PLAN }, events), "failed");
  } finally {
    chmodSync(dir, 0o755);
  }
  const last = events.at(-1);
  assert.equal(last?.type === "plan" && last.state, "failed");
});

test("reports a failed step when plan.json has a bad shape", async (t) => {
  t.mock.method(console, "error", () => {});
  writeFileSync(
    join(dir, "plan.json"),
    JSON.stringify({ version: PLAN_VERSION }),
  );
  assert.equal(await step({ force: false, bin: PLAN }), "failed");
});

async function withFakeCoach(
  status: number,
  body: (draft: string) => unknown,
  run: (address: string) => Promise<void>,
) {
  const draft = JSON.parse(
    execFileSync(PLAN, { input: "" }).toString(),
  ).structured_output;
  const server: Server = createServer((_req, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body(JSON.stringify(draft))));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

function useCompatible(address: string) {
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({
      version: 1,
      garmin: { apiKey: null },
      coach: { provider: "compatible", compatible: { address, model: "m" } },
    }),
  );
}

test("updates the plan with an API provider", async () => {
  await withFakeCoach(
    200,
    (draft) => ({
      choices: [{ finish_reason: "stop", message: { content: draft } }],
    }),
    async (address) => {
      useCompatible(address);
      assert.equal(await step({ force: true, bin: LOGGED_OUT }), "updated");
      assert.equal(readPlan(dir)!.days.length, 35);
    },
  );
});

test("keeps the old plan when the provider fails", async () => {
  await withFakeCoach(
    500,
    () => ({ error: { message: "boom" } }),
    async (address) => {
      useCompatible(address);
      const events: SyncEvent[] = [];
      assert.equal(await step({ force: true, bin: PLAN }, events), "failed");
      const last = events.at(-1);
      assert.ok(last?.type === "plan" && last.text.startsWith("The coach at"));
      assert.equal(readPlan(dir), null);
    },
  );
});

test("reports a failed step when settings.json cannot be read", async (t) => {
  t.mock.method(console, "error", () => {});
  writeFileSync(join(dir, "settings.json"), "not json");
  const events: SyncEvent[] = [];
  assert.equal(await step({ force: true, bin: PLAN }, events), "failed");
  const last = events.at(-1);
  assert.ok(last?.type === "plan" && /settings\.json/.test(last.text));
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, before, beforeEach, test } from "node:test";
import { crc32 } from "node:zlib";
import { zipSync } from "fflate";
import type { Summary, SyncEvent } from "../src/data-format.ts";
import { fitPath, readIndex, writeIndex } from "../server/data-dir.ts";
import { UPLOAD_NAMES, uploadRun } from "../server/upload.ts";
import { fitFile } from "./fit-fixture.ts";

const PLAN = join(import.meta.dirname, "fixtures", "fake-claude-plan.ts");
const today = "2026-12-08";
const start = Date.UTC(2026, 11, 7, 6);

let out: string;
let dir: string;
before(() => chmodSync(PLAN, 0o755));
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), "upload-out-"));
  dir = mkdtempSync(join(tmpdir(), "upload-in-"));
});
afterEach(() => {
  rmSync(out, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

/** A run file with one sample per minute, `day` days after `start` */
const run = (day = 0) =>
  fitFile({
    start: start + day * 86_400_000,
    samples: Array.from({ length: 31 }, (_, i) => [i * 60, i * 150]),
    sport: "running",
  });

const bytes = (text: string) => new TextEncoder().encode(text);

/** A zip of stored entries with data descriptors, as macOS Finder writes them */
function descriptorZip(files: Record<string, Uint8Array>) {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [path, data] of Object.entries(files)) {
    const name = Buffer.from(path);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 6); // sizes and CRC follow the data
    local.writeUInt16LE(name.length, 26);
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(data.length, 8);
    descriptor.writeUInt32LE(data.length, 12);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, name);
    parts.push(local, name, Buffer.from(data), descriptor);
    offset += 30 + name.length + data.length + 16;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, directory, end]));
}

/** Writes the files to the upload folder as the server does: 1.fit, 2.zip, ... and names.json */
function upload(files: [string, Uint8Array][]) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  const extension = (name: string) => {
    const e = name.slice(name.lastIndexOf(".")).toLowerCase();
    return e === ".fit" || e === ".zip" ? e : ".other";
  };
  for (const [index, [name, data]] of files.entries())
    writeFileSync(join(dir, `${index + 1}${extension(name)}`), data);
  writeFileSync(
    join(dir, UPLOAD_NAMES),
    JSON.stringify(files.map(([name]) => name)),
  );
}

async function go(bin: string | null = PLAN) {
  const events: SyncEvent[] = [];
  await uploadRun(out, dir, (e) => events.push(e), { today, bin });
  const last = events.at(-1);
  assert.equal(last?.type, "done");
  return {
    events,
    text: last?.type === "done" ? last.text : "",
    changed: last?.type === "done" && last.changed,
  };
}

test("adds the activities of .fit files", async () => {
  upload([
    ["a.fit", run(0)],
    ["b.fit", run(1)],
  ]);
  const { text, changed } = await go();
  assert.match(text, /^2 new activities/);
  assert.ok(changed);
  const index = readIndex(out);
  assert.equal(index.length, 2);
  assert.ok(index.every((a) => a.source === "file"));
  assert.ok(index.every((a) => existsSync(fitPath(out, a.id))));
});

test("reads the .fit files in a zip", async () => {
  upload([["all.zip", zipSync({ "a/run.fit": run(0), "b/ride.FIT": run(1) })]]);
  const { text } = await go();
  assert.match(text, /^2 new activities/);
  assert.equal(readIndex(out).length, 2);
});

test("skips the extra files a Mac puts in a zip", async () => {
  upload([
    [
      "all.zip",
      zipSync({
        "a/run.fit": run(0),
        "__MACOSX/a/._run.fit": bytes("junk"),
        "a/._x.fit": bytes("junk"),
      }),
    ],
  ]);
  const { text } = await go();
  assert.match(text, /^1 new activity/);
  assert.doesNotMatch(text, /Could not read/);
});

test("says which files could not be read and why", async () => {
  upload([
    ["notes.txt", bytes("hello")],
    ["broken.fit", bytes("random bytes that are no fit file")],
    ["empty.zip", zipSync({ "readme.txt": bytes("hi") })],
    ["bad.zip", bytes("not a zip")],
    ["short.fit", fitFile({ start, samples: [[0, 0]], noSession: true })],
  ]);
  const { text } = await go();
  assert.match(text, /^No new activities\. Could not read: /);
  assert.match(text, /notes\.txt \(not a \.fit or \.zip file\)/);
  assert.match(text, /broken\.fit \(not a \.fit file that can be read\)/);
  assert.match(text, /empty\.zip \(has no \.fit files in it\)/);
  assert.match(text, /bad\.zip \(not a zip file that can be opened\)/);
  assert.match(text, /short\.fit \(has no activity in it\)/);
});

test("names a .fit file in a zip by the zip and its path", async () => {
  upload([["all.zip", zipSync({ "a/broken.fit": bytes("nope") })]]);
  const { text } = await go();
  assert.match(text, /all\.zip\/a\/broken\.fit \(not a \.fit file/);
});

test("adds nothing the second time", async () => {
  const files: [string, Uint8Array][] = [
    ["a.fit", run(0)],
    ["b.fit", run(1)],
  ];
  upload(files);
  await go();
  upload(files);
  const { text, changed } = await go();
  assert.equal(text, "No new activities. 2 already here");
  assert.ok(!changed);
  assert.equal(readIndex(out).length, 2);
});

test("finds a Garmin activity that is already stored", async () => {
  writeIndex(out, [
    {
      id: 1,
      source: "garmin",
      sourceIds: { garmin: "1" },
      name: "Morning run",
      type: "running",
      start,
      local: start,
      elapsed: 1800,
      dur: 1800,
      dist: 4500,
      track: false,
      gps: false,
    } as Summary,
  ]);
  upload([["a.fit", run(0)]]);
  const { text, changed } = await go();
  assert.equal(
    text,
    "No new activities. 1 already here, 1 of them got its recording",
  );
  assert.ok(changed);
  const index = readIndex(out);
  assert.equal(index.length, 1);
  assert.equal(index[0].track, true);
  assert.ok(existsSync(fitPath(out, 1)));
});

test("fills missing best times once", async () => {
  upload([["a.fit", run(0)]]);
  await go();
  const index = readIndex(out);
  delete index[0].best;
  writeIndex(out, index);
  const computing = (events: SyncEvent[]) =>
    events.some(
      (e) => e.type === "status" && e.text.startsWith("Computing best times"),
    );
  const first = await go();
  assert.ok(computing(first.events));
  assert.ok(first.changed);
  assert.ok(readIndex(out)[0].best);
  const second = await go();
  assert.ok(!computing(second.events));
  assert.ok(!second.changed);
});

test("says when a .fit file is not an activity", async () => {
  upload([
    ["course.fit", fitFile({ start, samples: [[0, 0]], type: "course" })],
  ]);
  const { text } = await go();
  assert.match(text, /course\.fit \(not an activity file\)/);
});

test("reads the other .fit files of a zip when one is damaged", async () => {
  const zip = zipSync(
    { "a/bad.fit": run(1), "b/good.fit": run(0) },
    { level: 6 },
  );
  // Breaks the deflate stream of the first entry, just after its name
  const at = 30 + "a/bad.fit".length;
  zip.fill(0xff, at, at + 40);
  upload([["all.zip", zip]]);
  const { text } = await go();
  assert.match(
    text,
    /^1 new activity\. Could not read: all\.zip\/a\/bad\.fit \(not a \.fit file that can be read\)$/,
  );
});

test("reads a zip with data descriptors whose data looks like zip headers", async () => {
  const signature = String.fromCharCode(0x50, 0x4b, 3, 4);
  const odd = fitFile({
    start: start + 86_400_000,
    samples: Array.from({ length: 31 }, (_, i) => [i * 60, i * 150]),
    sport: "running",
    session: { sportProfileName: signature },
  });
  assert.ok(Buffer.from(odd).includes(Buffer.from(signature, "latin1")));
  upload([
    [
      "finder.zip",
      descriptorZip({
        "a.fit": run(0),
        "b.fit": odd,
        "c.fit": run(2),
        "d.fit": run(3),
      }),
    ],
  ]);
  const { text } = await go();
  assert.equal(text, "4 new activities");
  assert.equal(readIndex(out).length, 4);
});

test("a disk error while adding a zip fails the run", async () => {
  writeFileSync(join(out, "fit"), "not a folder");
  upload([["all.zip", zipSync({ "a.fit": run(0) })]]);
  await assert.rejects(go(), (error: NodeJS.ErrnoException) => !!error.code);
});

test("points a full Garmin export to npm run import", async () => {
  upload([["export.zip", zipSync({ "DI_CONNECT/part1.zip": zipSync({}) })]]);
  const { text } = await go();
  assert.match(
    text,
    /export\.zip \(a Garmin export: use npm run import for it\)/,
  );
});

test("lists at most 5 unreadable files", async () => {
  upload(
    Array.from({ length: 7 }, (_, i): [string, Uint8Array] => [
      `n${i}.txt`,
      bytes("x"),
    ]),
  );
  const { text } = await go();
  assert.match(text, /n4\.txt \(not a \.fit or \.zip file\) and 2 more/);
  assert.doesNotMatch(text, /n5\.txt/);
});

test("reports the plan failure after what it added", async () => {
  upload([["a.fit", run(0)]]);
  const { text } = await go(null);
  assert.match(text, /^1 new activity\. Plan not updated: /);
});

test("an empty upload says so", async () => {
  upload([]);
  const { text, changed } = await go();
  assert.equal(text, "No files were added");
  assert.ok(!changed);
});

test("reads a .FIT file in upper case", async () => {
  upload([["RUN.FIT", run(0)]]);
  const { text } = await go();
  assert.match(text, /^1 new activity/);
});

test("reports a Reading event for each file", async () => {
  upload([
    ["a.fit", run(0)],
    ["b.txt", bytes("x")],
  ]);
  const { events } = await go();
  const progress = events.flatMap((e) =>
    e.type === "progress" ? [[e.done, e.total, e.text]] : [],
  );
  assert.deepEqual(progress.slice(0, 2), [
    [1, 2, "Reading a.fit"],
    [2, 2, "Reading b.txt"],
  ]);
});

test("a names.json that cannot be read is an error", async () => {
  upload([]);
  for (const text of ["not json", '{"a":1}', "[1, 2]"]) {
    writeFileSync(join(dir, UPLOAD_NAMES), text);
    await assert.rejects(go(), /The upload could not be read\./);
  }
});

/** sync.ts --upload as a child process that cannot reach Claude Code */
function sync(dir: string) {
  const empty = mkdtempSync(join(tmpdir(), "upload-env-"));
  try {
    return spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "..", "server", "sync.ts"),
        "--upload",
        dir,
        "--out",
        out,
      ],
      {
        env: {
          PATH: [empty, dirname(process.execPath)].join(delimiter),
          HOME: empty,
        },
        encoding: "utf8",
      },
    );
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
}

test("sync.ts --upload removes the upload folder afterwards", () => {
  upload([["a.fit", run(0)]]);
  const result = sync(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1 new activity/);
  assert.ok(!existsSync(dir));
});

test("sync.ts --upload removes the upload folder when the run fails", () => {
  upload([["a.fit", run(0)]]);
  writeFileSync(join(dir, UPLOAD_NAMES), "not json");
  const result = sync(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /The upload could not be read\./);
  assert.ok(!existsSync(dir));
});

// Adds the activities of uploaded .fit and .zip files, in a run like a sync.
import { readdirSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { Unzip, UnzipInflate } from "fflate";
import type { SyncEvent } from "../src/data-format.ts";
import { type Day, todayLocal } from "../src/days.ts";
import { readIndex, UserError, writeIndex } from "./data-dir.ts";
import { type FitProblem, readFit } from "./fit-scan.ts";
import { addFitActivities } from "./merge.ts";
import { count, fillMissingBestTimes, planStep } from "./run-steps.ts";

/** The upload folder: files named 1, 2, ... with their extension, and names.json, an array of the original names in the same order. */
export const UPLOAD_NAMES = "names.json";

const MAX_LISTED = 5;
const ZIP_CHUNK = 1024 * 1024;

const REASONS: Record<FitProblem, string> = {
  unreadable: "not a .fit file that can be read",
  "not an activity": "not an activity file",
  empty: "has no activity in it",
};

const isFit = (name: string) => name.toLowerCase().endsWith(".fit");

const isMacJunk = (path: string) =>
  path.startsWith("__MACOSX/") || basename(path).startsWith("._");

/** Starts with the signature of a file entry or of an empty zip */
const isZip = (data: Uint8Array) =>
  data[0] === 0x50 &&
  data[1] === 0x4b &&
  ((data[2] === 3 && data[3] === 4) || (data[2] === 5 && data[3] === 6));

/**
 * Calls `onFit` with each .fit entry of the zip, inflated one at a time, or with null when it can't be inflated.
 * Returns the number of .zip entries. Throws when the zip can't be read.
 */
function readZip(
  zip: Uint8Array,
  onFit: (path: string, data: Uint8Array | null) => void,
) {
  if (!isZip(zip)) throw new Error("Not a zip file");
  const ready: [string, Uint8Array | null][] = [];
  let zips = 0;
  const unzip = new Unzip((file) => {
    if (isMacJunk(file.name)) return;
    if (file.name.toLowerCase().endsWith(".zip")) zips++;
    if (!isFit(file.name)) return;
    if (file.compression !== 0 && file.compression !== 8) {
      ready.push([file.name, null]);
      return;
    }
    const chunks: Uint8Array[] = [];
    let failed = false;
    let done = false;
    file.ondata = (error, chunk, final) => {
      if (done) return;
      if (error) failed = true;
      else chunks.push(chunk);
      if (!final) return;
      done = true;
      ready.push([file.name, failed ? null : Buffer.concat(chunks)]);
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  for (let at = 0; at < zip.length; at += ZIP_CHUNK) {
    unzip.push(zip.subarray(at, at + ZIP_CHUNK), at + ZIP_CHUNK >= zip.length);
    for (const [path, data] of ready.splice(0)) onFit(path, data);
  }
  return zips;
}

function readNames(dir: string): string[] {
  try {
    const names = JSON.parse(readFileSync(join(dir, UPLOAD_NAMES), "utf8"));
    if (Array.isArray(names) && names.every((n) => typeof n === "string"))
      return names;
  } catch {}
  throw new UserError("The upload could not be read.");
}

export async function uploadRun(
  out: string,
  dir: string,
  report: (e: SyncEvent) => void,
  options: { today?: Day; bin?: string | null },
): Promise<void> {
  const names = readNames(dir);
  if (!names.length) {
    report({ type: "done", text: "No files were added", changed: false });
    return;
  }
  const activities = readIndex(out);
  const before = JSON.stringify(activities);
  let added = 0;
  let known = 0;
  const failed: string[] = [];

  const fail = (name: string, problem: FitProblem) => {
    failed.push(`${name} (${REASONS[problem]})`);
  };
  const addFile = (name: string, data: Uint8Array) => {
    const scan = readFit(data);
    if (typeof scan === "string") return fail(name, scan);
    if (!scan.sessions.length) return fail(name, "empty");
    const result = addFitActivities(out, activities, data, scan, "file", null);
    added += result.added.length;
    known += result.known.length;
  };

  const stored = readdirSync(dir)
    .filter((file) => file !== UPLOAD_NAMES)
    .sort((a, b) => parseInt(a) - parseInt(b));
  for (const [index, name] of names.entries()) {
    report({
      type: "progress",
      done: index + 1,
      total: names.length,
      text: `Reading ${name}`,
    });
    const file = stored.find((f) => parseInt(f) === index + 1);
    const extension = file ? extname(file).toLowerCase() : "";
    if (!file || (extension !== ".fit" && extension !== ".zip")) {
      failed.push(`${name} (not a .fit or .zip file)`);
      continue;
    }
    const data = new Uint8Array(readFileSync(join(dir, file)));
    if (extension === ".fit") {
      addFile(name, data);
      continue;
    }
    let fits = 0;
    let zips: number;
    try {
      zips = readZip(data, (path, entry) => {
        fits++;
        if (entry) addFile(`${name}/${path}`, entry);
        else fail(`${name}/${path}`, "unreadable");
      });
    } catch {
      failed.push(`${name} (not a zip file that can be opened)`);
      continue;
    }
    if (!fits)
      failed.push(
        `${name} (${zips ? "a Garmin export: use npm run import for it" : "has no .fit files in it"})`,
      );
  }

  fillMissingBestTimes(out, activities, report);
  const changed = JSON.stringify(activities) !== before;
  if (changed) {
    writeIndex(out, activities);
    report({ type: "saved" });
  }
  const plan = await planStep(out, report, {
    today: options.today ?? todayLocal(),
    bin: options.bin,
  });

  const parts = [
    added
      ? count(added, "new activity", "new activities")
      : "No new activities",
  ];
  if (known) parts.push(`${known} already here`);
  if (failed.length) {
    const more = failed.length - MAX_LISTED;
    parts.push(
      `Could not read: ${failed.slice(0, MAX_LISTED).join(", ")}${more > 0 ? ` and ${more} more` : ""}`,
    );
  }
  if (plan.failure !== null) parts.push(`Plan not updated: ${plan.failure}`);
  report({
    type: "done",
    text: parts.join(". "),
    changed: changed || plan.updated,
  });
}

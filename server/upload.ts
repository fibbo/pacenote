// Adds the activities of uploaded .fit and .zip files, in a run like a sync.
import { readdirSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { unzipSync } from "fflate";
import type { SyncEvent } from "../src/data-format.ts";
import { type Day, todayLocal } from "../src/days.ts";
import { readIndex, UserError, writeIndex } from "./data-dir.ts";
import { type FitProblem, readFit } from "./fit-scan.ts";
import { addFitActivities } from "./merge.ts";
import { count, fillMissingBestTimes, planStep } from "./run-steps.ts";

/** The upload folder: files named 1, 2, ... with their extension, and names.json, an array of the original names in the same order. */
export const UPLOAD_NAMES = "names.json";

const MAX_LISTED = 5;
const ZIP_GROUP = 50;

const REASONS: Record<FitProblem, string> = {
  unreadable: "not a .fit file that can be read",
  "not an activity": "not an activity file",
  empty: "has no activity in it",
};

const isFit = (name: string) => name.toLowerCase().endsWith(".fit");

const isMacJunk = (path: string) =>
  path.startsWith("__MACOSX/") || basename(path).startsWith("._");

/** The entry names of a zip, from its central directory. Throws when the data is not a zip. */
function listZip(zip: Uint8Array) {
  const names: string[] = [];
  unzipSync(zip, {
    filter: (file) => {
      names.push(file.name);
      return false;
    },
  });
  return names;
}

function inflate(zip: Uint8Array, names: string[]) {
  const wanted = new Set(names);
  return unzipSync(zip, { filter: (file) => wanted.has(file.name) });
}

/**
 * The entries of a zip, inflated a group at a time, with null for one that can't be inflated.
 * A group that fails is tried again one entry at a time, so a damaged entry only fails itself.
 */
function* zipEntries(
  zip: Uint8Array,
  names: string[],
): Generator<[string, Uint8Array | null]> {
  for (let i = 0; i < names.length; i += ZIP_GROUP) {
    const group = names.slice(i, i + ZIP_GROUP);
    let files: Record<string, Uint8Array> | null = null;
    try {
      files = inflate(zip, group);
    } catch {}
    for (const name of group) {
      if (files) yield [name, files[name] ?? null];
      else {
        let data: Uint8Array | null = null;
        try {
          data = inflate(zip, [name])[name] ?? null;
        } catch {}
        yield [name, data];
      }
    }
  }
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
  let recorded = 0;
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
    recorded += result.recorded.length;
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
    let entries: string[];
    try {
      entries = listZip(data).filter((path) => !isMacJunk(path));
    } catch {
      failed.push(`${name} (not a zip file that can be opened)`);
      continue;
    }
    const fits = entries.filter(isFit);
    if (!fits.length) {
      const nested = entries.some((path) =>
        path.toLowerCase().endsWith(".zip"),
      );
      failed.push(
        `${name} (${nested ? "a Garmin export: use npm run import for it" : "has no .fit files in it"})`,
      );
    }
    for (const [path, entry] of zipEntries(data, fits))
      if (entry) addFile(`${name}/${path}`, entry);
      else fail(`${name}/${path}`, "unreadable");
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
  if (known) {
    const got = recorded === 1 ? "its recording" : "their recordings";
    parts.push(
      `${known} already here${recorded ? `, ${recorded} of them got ${got}` : ""}`,
    );
  }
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

// Adds the activities of uploaded .fit and .zip files, in a run like a sync.
import { readdirSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { unzipSync } from "fflate";
import type { SyncEvent } from "../src/data-format.ts";
import { type Day, todayLocal } from "../src/days.ts";
import { readIndex, UserError, writeIndex } from "./data-dir.ts";
import { scanFit } from "./fit-scan.ts";
import { addFitActivities } from "./merge.ts";
import { fillMissingBestTimes, planStep } from "./run-steps.ts";

/** The upload folder: files named 1, 2, ... with their extension, and names.json, an array of the original names in the same order. */
export const UPLOAD_NAMES = "names.json";

const MAX_LISTED = 5;

const isFit = (name: string) => name.toLowerCase().endsWith(".fit");

const isMacJunk = (path: string) =>
  path.startsWith("__MACOSX/") || basename(path).startsWith("._");

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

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
  let added = 0;
  let known = 0;
  let changed = false;
  const failed: string[] = [];

  const addFile = (name: string, data: Uint8Array) => {
    const scan = scanFit(data);
    if (!scan) {
      failed.push(`${name} (not a .fit file that can be read)`);
      return;
    }
    if (!scan.sessions.length) {
      failed.push(`${name} (has no activity in it)`);
      return;
    }
    const result = addFitActivities(out, activities, data, "file", null);
    added += result.added.length;
    known += result.known.length;
    changed ||= result.added.length > 0;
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
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(data, {
        filter: (entry) => isFit(entry.name) && !isMacJunk(entry.name),
      });
    } catch {
      failed.push(`${name} (not a zip file that can be opened)`);
      continue;
    }
    const paths = Object.keys(entries);
    if (!paths.length) failed.push(`${name} (has no .fit files in it)`);
    for (const path of paths) addFile(`${name}/${path}`, entries[path]);
  }

  if (changed) writeIndex(out, activities);
  report({ type: "saved" });
  fillMissingBestTimes(out, activities, report);
  const plan = await planStep(out, report, {
    today: options.today ?? todayLocal(),
    bin: options.bin,
  });

  const parts = [
    added
      ? plural(added, "new activity", "new activities")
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

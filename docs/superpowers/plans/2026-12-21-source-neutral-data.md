# Source-Neutral Data Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Activities can come from more than one source without showing up twice, an activity summary can be built from a `.fit` file alone, and the coach and the health panel work for users without Garmin's health data.

**Architecture:** `Summary` gets `source` and `sourceIds`, and `data/index.json` goes to version 3, upgraded in place from version 2.
A new `server/fit-summary.ts` builds summaries from a `.fit` file's sessions, and a new `server/merge.ts` holds the rules for finding a stored activity and merging a new copy into it.
The Garmin sync uses those rules. Uploads (part 4) and Polar (part 5) will call `addFitActivities` from `server/merge.ts`.

**Tech Stack:** TypeScript, `@garmin/fitsdk` (already used), Svelte 5 runes, Node 24 `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-14-sources-and-coach-providers-design.md` (part 2, "Source-neutral data", and the sections "Activities from more than one source" and "Without health data").

## Global Constraints

- Never use the em dash. Simple words in UI text and comments, comments kept to a minimum.
- No build step for `server/`. Files loaded by `node --test` import with explicit `.ts` endings and never import `.svelte.ts`.
- `src/data-format.ts` must not import anything.
- No new npm dependencies.
- `npm run check`, `npm test` and `npx prettier --check .` must be clean after every task.
- `DATA_VERSION` goes from 2 to 3. A version 2 index is upgraded by setting `source: "garmin"` and `sourceIds: { garmin: String(id) }` on every activity and writing it back, never by asking the user to import again.
- Ids stay numbers. Garmin keeps its ids. An activity from Polar or a file gets its UTC start time in ms as its id.
- An activity keeps its id forever, whichever source comes later.
- Two copies are the same activity when `recordingMismatch(...) < 60`, unless the stored one already has an id from the new copy's source.
- Garmin's summary fields win over ones built from a file. A file or Polar copy of a stored activity only adds its recording if the stored one has none.
- Fields a `.fit` file does not have (training load, training effect) stay null.
- This part does not depend on part 1 (settings). Work on a branch `fibbo/source-neutral-data` in a worktree made with `git worktree add --no-track -b fibbo/source-neutral-data <path> origin/main`.
- Commits GPG-signed, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No push without asking.

## Review Focus

1. A real version 2 `data/` with thousands of activities: the server upgrades it once at startup, the page loads it without "Data needs updating", and nothing else in it changes. (Task 1)
2. The Garmin copy of an activity arrives after a file copy: the id, `data/fit/<id>.fit`, `#/a/<id>` and the plan's `activityIds` stay the same, `source` becomes `"garmin"`, and a missing recording is downloaded with the Garmin id, not the stored id. (Task 3)
3. Two different activities start within a minute of each other, for example a 5 min warm-up file and a 60 min run: the duration keeps them apart. An activity that already has a Garmin id never takes a second Garmin activity. (Task 3)
4. A `.fit` file without an activity message, without a local timestamp, with a sport Pacenote doesn't know, or with no sessions: it still gives sensible summaries (type `"other"`, the local time from this computer's time zone), or none, and never throws. (Task 2)
5. A user with only some health values (say resting HR and sleep), or none at all and no training load: the panel shows only those tiles and charts, the tile grid has no stray borders at any width, and with nothing the panel is hidden. (Task 4)

---

### Task 1: Version 3 with the source of each activity

**Files:**

- Modify: `src/data-format.ts`, `server/data-dir.ts`, `server/serve.ts`, `server/sync.ts`, `server/import.ts`, `server/demo-data.ts`, `src/data.ts`
- Test: `test/data-dir.test.ts`, plus the `summary()` helpers of existing tests that build a `Summary`

**Interfaces:**

- Produces, in `src/data-format.ts`:
  - `export const DATA_VERSION = 3;`
  - `export type Source = "garmin" | "polar" | "file";`
  - `Summary` gets `source: Source` (where the summary fields came from) and `sourceIds: { garmin?: string; polar?: string }` (the activity's id at each source; a file has none).
- Produces, in `server/data-dir.ts`:
  - `export function upgradeIndex(out: string): boolean`: rewrites a version 2 `index.json` as version 3 as described in the Global Constraints, keeping the activity order and every other field. Returns whether it wrote. Does nothing when the file is missing or already version 3.
  - `readIndex` calls `upgradeIndex` first, and still throws the `UserError` for any other version.
- `server/serve.ts` calls `upgradeIndex(DATA_DIR)` once before it listens, so the page never sees version 2. A `UserError` there is printed and the server still starts.
- `summarize` in `server/sync.ts` and `server/import.ts` and the demo data set `source: "garmin"` and `sourceIds: { garmin: String(id) }`.
- `src/data.ts` keeps comparing with `DATA_VERSION`, so it now expects 3.

- [ ] **Step 1: Write the failing tests** in `test/data-dir.test.ts`:
  - a version 2 index with two activities (ids 25383655173 and 7) reads back with `source: "garmin"` and `sourceIds: { garmin: "25383655173" }` / `{ garmin: "7" }`, all other fields deep-equal, and the file on disk now has `version: 3`.
  - `upgradeIndex` returns true the first time and false the second time, and false for an empty folder.
  - a version 1 index still throws `UserError`.
- [ ] **Step 2: Run** `node --test test/data-dir.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the format, the upgrade, the server call and the new fields in every place that builds a `Summary`. Fix the test helpers `npm run check` points to.
- [ ] **Step 4: Run** `npm test && npm run check`. Expected: PASS, 0 errors.
- [ ] **Step 5: Commit** "Record where each activity came from, as data version 3".

### Task 2: Summaries from a .fit file

**Files:**

- Create: `server/fit-summary.ts`
- Modify: `server/fit-scan.ts`, `test/fit-fixture.ts`
- Test: `test/fit-summary.test.ts`

**Interfaces:**

- Produces, in `server/fit-scan.ts`: `FitScan` gets
  - `sessions: FitSession[]`, one per session message with a start time, in file order, where `export interface FitSession { start: number; sport: string | null; subSport: string | null; values: Record<string, unknown> }` and `values` is the decoded session message as the SDK gives it.
  - `localOffsetMs: number | null`: from the activity message, `(localTimestamp + 631065600) * 1000 - timestamp.getTime()`. The SDK returns `localTimestamp` as seconds since the FIT epoch (checked). null when there is no activity message or either field is missing.
- Produces, in `server/fit-summary.ts`:
  - `export function fitType(sport: string | null, subSport: string | null): string`: a Garmin type key that `src/sports.ts` knows, from the SDK's camelCase names:

    | sport              | subSport → type                                                                                                                                                                                                                                          | otherwise           |
    | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
    | `running`          | `treadmill` → `treadmill_running`, `trail` → `trail_running`, `track` → `track_running`, `street` → `street_running`, `indoorRunning` → `indoor_running`, `virtualActivity` → `virtual_run`                                                              | `running`           |
    | `cycling`          | `indoorCycling`/`spin` → `indoor_cycling`, `road` → `road_biking`, `mountain` → `mountain_biking`, `gravelCycling` → `gravel_cycling`, `cyclocross` → `cyclocross`, `virtualActivity` → `virtual_ride`, `eBikeFitness` → `e_bike_fitness`, `bmx` → `bmx` | `cycling`           |
    | `swimming`         | `lapSwimming` → `lap_swimming`, `openWater` → `open_water_swimming`                                                                                                                                                                                      | `swimming`          |
    | `walking`          | `casualWalking` → `casual_walking`, `speedWalking` → `speed_walking`                                                                                                                                                                                     | `walking`           |
    | `hiking`           |                                                                                                                                                                                                                                                          | `hiking`            |
    | `mountaineering`   |                                                                                                                                                                                                                                                          | `mountaineering`    |
    | `training`         | `strengthTraining` → `strength_training`, `yoga` → `yoga`, `pilates` → `pilates`, `cardioTraining` → `cardio_training`, `breathing` → `breathwork`                                                                                                       | `strength_training` |
    | `hiit`             |                                                                                                                                                                                                                                                          | `hiit`              |
    | `fitnessEquipment` |                                                                                                                                                                                                                                                          | `fitness_equipment` |
    | `rockClimbing`     | `bouldering` → `bouldering`                                                                                                                                                                                                                              | `indoor_climbing`   |
    | `transition`       |                                                                                                                                                                                                                                                          | `transition`        |
    | anything else      |                                                                                                                                                                                                                                                          | `other`             |

  - `export function summariesFromFit(scan: FitScan, source: "polar" | "file", sourceId: string | null): Summary[]`: one summary per entry of `scan.sessions`, built from `values`:
    - `id`: the session start in ms. `start`: the same. `local`: `start + (scan.localOffsetMs ?? -new Date(start).getTimezoneOffset() * 60000)`.
    - `type`: `fitType(...)`. `name`: the type key (the page shows its label). `loc`: null.
    - `dist` ← `totalDistance` (1 decimal), `dur` ← `totalTimerTime`, `elapsed` ← `totalElapsedTime`, `mov` ← `totalMovingTime` else `totalTimerTime` (all 1 decimal), `spd` ← `enhancedAvgSpeed` ?? `avgSpeed`, `maxSpd` ← `enhancedMaxSpeed` ?? `maxSpeed` (3 decimals), `hr` ← `avgHeartRate`, `maxHr` ← `maxHeartRate`, `up` ← `totalAscent`, `down` ← `totalDescent`, `cal` ← `totalCalories`, `pwr` ← `avgPower`, `np` ← `normalizedPower`, `maxPwr` ← `maxPower`, `laps` ← `numLaps`, `lat`/`lon` ← `startPositionLat`/`startPositionLong` in degrees (semicircles × 180 / 2³¹).
    - `cad`: on foot (`sportOf(type)` is run or hike) `2 × (avgCadence + (avgFractionalCadence ?? 0))`, rounded, as the summary counts steps; otherwise `avgCadence`.
    - `te`, `ate`, `teLabel`, `load`, `steps`, `zones`: null. `vo2`: `scan.vo2`. `fav`, `pr`, `track`, `gps`: false.
    - `source`: the argument. `sourceIds`: `{ polar: sourceId }` for Polar with an id, else `{}`.
    - Any field that is missing or not a finite number is null. Never throws.
- Produces, in `test/fit-fixture.ts`: `fitFile` options get `sport?`, `subSport?`, `localOffsetS?` (writes an activity message with `localTimestamp`), and `session?: Partial<SessionMesg>` merged into each session message.

- [ ] **Step 1: Write the failing tests** in `test/fit-summary.test.ts`:
  - `fitType("running", "trail")` is `"trail_running"`, `fitType("cycling", "indoorCycling")` is `"indoor_cycling"`, `fitType("swimming", null)` is `"swimming"`, `fitType("training", "strengthTraining")` is `"strength_training"`, `fitType("golf", null)` and `fitType(null, null)` are `"other"`. Every non-`"other"` result of the table is listed in some sport's `garminTypes` in `src/sports.ts` (loop over the table).
  - a running file starting `Date.UTC(2026, 11, 7, 6)` with `localOffsetS: 3600`, `totalDistance: 10000`, `totalTimerTime: 3000`, `totalElapsedTime: 3060`, `avgHeartRate: 150`, `avgCadence: 85`, `avgFractionalCadence: 0.5`, `enhancedAvgSpeed: 3.333` gives one summary with `id` and `start` `Date.UTC(2026, 11, 7, 6)`, `local` one hour later, `type: "running"`, `dist: 10000`, `dur: 3000`, `elapsed: 3060`, `hr: 150`, `cad: 171`, `spd: 3.333`, `load: null`, `te: null`, `source: "file"`, `sourceIds: {}`.
  - a cycling file with `avgCadence: 90` gives `cad: 90`.
  - a file without an activity message gets `local` from this computer's offset for that day.
  - a file with two sessions (`sessions: [[0, 600], [700, 1800]]`) gives two summaries with ids 700 000 ms apart.
  - `summariesFromFit(scan, "polar", "2AC312F")[0].sourceIds` deep-equals `{ polar: "2AC312F" }`.
  - a session with no `totalDistance` gives `dist: null`, not 0 or NaN.
- [ ] **Step 2: Run** `node --test test/fit-summary.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** the scan fields, the fixture options and `server/fit-summary.ts`.
- [ ] **Step 4: Run** `npm test && npm run check`. Expected: PASS, 0 errors.
- [ ] **Step 5: Commit** "Build activity summaries from the sessions of a .fit file".

### Task 3: One activity, whichever source it came from

**Files:**

- Create: `server/merge.ts`
- Modify: `server/sync.ts`
- Test: `test/merge.test.ts`, `test/sync.test.ts`

**Interfaces:**

- Consumes: `summariesFromFit`, `FitScan` (Task 2); `scanFit`, `saveFit` as today.
- Produces, in `server/merge.ts`:
  - `export const MATCH_SECONDS = 60;`
  - `export const secondsOf = (a: Summary) => a.elapsed || a.dur || 0;`
  - `export function findStored(activities: Summary[], source: Source, sourceId: string | null, start: number, seconds: number): Summary | null`: the activity whose `sourceIds[source]` is `sourceId`, if any; otherwise the one with the lowest `recordingMismatch` below `MATCH_SECONDS` among those with no id from `source`. (`"file"` never has ids, so files match any activity.)
  - `export function freeId(activities: Summary[], start: number): number`: `start`, or the next number up that no activity uses.
  - `export function addFitActivities(out: string, activities: Summary[], data: Uint8Array, source: "polar" | "file", sourceId: string | null): { added: Summary[]; known: Summary[] }`: scans the file, and for each summary from `summariesFromFit` either merges it into the stored match (adds `sourceIds[source]`; if the stored one has no recording, `saveFit` under the stored id) or gives it `freeId(...)`, stores its recording with `saveFit`, and pushes it into `activities`. Returns `{ added: [], known: [] }` for a file that `scanFit` can't read; part 4 turns that into "could not be read". Does not write `index.json`.
- Changes, in `server/sync.ts`:
  - `mergeRemote` finds the stored activity with `findStored(activities, "garmin", String(raw.activityId), fresh.start, secondsOf(fresh))` instead of by id. A new one is added under the Garmin id as today.
  - `updateSummary(old, fresh)` never copies `id`, `source` or `sourceIds`. It then sets `old.source = "garmin"` and `old.sourceIds.garmin = String(raw.activityId)`.
  - A stored activity that just got its Garmin id and has no recording goes into `todo`.
  - The recording download uses `Number(activity.sourceIds.garmin)`, not `activity.id`. The file is still saved under `activity.id`.

- [ ] **Step 1: Write the failing tests** in `test/merge.test.ts`, with `fitFile` from `test/fit-fixture.ts` and a temp folder:
  - `findStored` finds by `sourceIds.garmin` even when the start differs by an hour.
  - a file activity starting 20 s later and 10 s longer than a stored Garmin one matches it; one with 60 s more mismatch does not.
  - a 5 min activity and a 60 min activity starting at the same second do not match.
  - a Garmin copy never matches a stored activity that has a different `sourceIds.garmin`.
  - `freeId` returns `start + 1` when `start` is taken.
  - `addFitActivities` of a new file adds one activity with `id` = its start, `source: "file"`, `track: true`, and `data/fit/<id>.fit` exists.
  - adding the same file again returns it in `known` and adds nothing.
  - a Polar copy of a stored Garmin activity with a recording adds `sourceIds.polar`, keeps every summary field and does not rewrite its `.fit` file (same mtime).
  - a Polar copy of a stored activity without a recording saves its recording under the stored id.
  - `addFitActivities` of `new Uint8Array([1, 2, 3])` returns `{ added: [], known: [] }`.
- [ ] **Step 2: Add the failing tests** to `test/sync.test.ts`:
  - a stored file activity (id = its start, `track: true`) and a Garmin API activity with the same start and duration: after `syncWith`, there is one activity, with the old id, `source: "garmin"`, `sourceIds.garmin` set, the Garmin name and distance, and `track` still true.
  - the same with a stored activity without a recording: the fake API's `fitFiles` is called with the Garmin id, and the recording is saved as `data/fit/<old id>.fit`.
- [ ] **Step 3: Run** `node --test test/merge.test.ts test/sync.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** `server/merge.ts` and the sync changes.
- [ ] **Step 5: Run** `npm test && npm run check`. Expected: PASS, 0 errors.
- [ ] **Step 6: Commit** "Match activities across sources so none shows up twice".

### Task 4: The coach and the health panel without health data

**Files:**

- Modify: `server/coach-prompt.ts`, `src/coach/health.ts`, `src/coach/HealthPanel.svelte`
- Test: `test/coach-prompt.test.ts`, `test/health.test.ts`

**Interfaces:**

- `buildPrompt` leaves out the sections "Health of the last 4 weeks" and "Health averages of the last 8 weeks" when no day of the last 8 weeks has a health value.
- `COACH_SYSTEM_PROMPT` gets, after the units line: "Health data may be missing. Then judge tiredness from the activities and the notes alone."
- `healthTiles` returns only the tiles that have a value (no tile whose value is "–"). The load tile counts as having a value when some activity has a `trainingLoad`.
- `export function chartsWithData(series: HealthSeries, activities: Activity[]): { rhr: boolean; hrv: boolean; sleep: boolean; load: boolean }` in `src/coach/health.ts`: a health chart has data when some value in the series is not null; the load chart when some activity has a `trainingLoad`.
- `HealthPanel.svelte` shows only the tiles and charts that have data, and nothing at all (not even the card) when none has. The "No health data yet" line goes away. The tile and chart grids look right with any number of tiles from 1 to 6 at every width: rework the `nth-child` border rules, for example a grid with `gap: 1px` on a border-colored background.

- [ ] **Step 1: Write the failing tests:**
  - `test/coach-prompt.test.ts`: with `health: []`, the prompt contains no `## Health` heading; with one health day in the last 8 weeks it contains both. `COACH_SYSTEM_PROMPT` matches `/Health data may be missing/`.
  - `test/health.test.ts`: `healthTiles([], [], TODAY)` is `[]`; with only `load(TODAY, 80)` it is one tile with key `"load"`; with days that only have `rhr` it is the `"rhr"` tile (plus `"load"` when an activity has a load). `chartsWithData` is all false for no days and no loads, and `{ rhr: true, hrv: false, sleep: false, load: false }` for days with only `rhr`.
- [ ] **Step 2: Run** `node --test test/coach-prompt.test.ts test/health.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the prompt, tile and chart changes and the panel.
- [ ] **Step 4: Run** `npm test && npm run check`. Expected: PASS, 0 errors.
- [ ] **Step 5: Commit** "Leave out health in the coach and the panel when there is none".

### Task 5: End-to-end check

No new files. Run the real app the way a user would, and fix anything that is off before the PR.

- [ ] **Step 1: Upgrade.** Copy the real `data/` to a temp folder, check its `index.json` is version 2, then `npm run build` and serve with `PACENOTE_DATA_DIR` set to the copy. Expected: the server upgrades it once (version 3, every activity `source: "garmin"`); the page loads, the list, an activity with its map and charts, the overview and the coach look as before.
- [ ] **Step 2: A file activity.** In a short script run from the repo, call `addFitActivities` on the copy with a `.fit` file of a recent activity from it, saved under another name, and with a `.fit` file of an activity that is not in it (take one from the demo data or a Garmin export), then `writeIndex`. Expected: the first is "known" and the list still has one copy; the second shows up with the right sport icon, local time, distance and map, and empty training effect fields don't leave broken labels in the activity view.
- [ ] **Step 3: Garmin after a file.** Remove one recent activity from the copy's `index.json`, add its `.fit` file as above (it gets a new id), then click Sync. Ask Philipp before this step, as it calls his Garmin account. Expected: one activity, still under the new id, now with Garmin's name, training effect and load.
- [ ] **Step 4: No health data.** Serve the demo data (`server/demo-data.ts`) without `health.json`, and once more with all loads set to null. Expected: the panel shows only the load tile and chart, then is hidden; the coach page has no gap where it was. Check light and dark mode and widths of 375, 800 and 1280 px.
- [ ] **Step 5: Commit** any fixes, then use superpowers:finishing-a-development-branch.

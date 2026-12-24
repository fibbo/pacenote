<img src="public/favicon.svg" alt="Pacenote logo" width="80" height="80">

# Pacenote

A single-page browser for your Garmin Connect activities, with a training coach run by Claude.

- **Coach** - the home page: the list of your activities on the left, and on the right a 4-week training plan that Claude keeps up to date, with a dashboard of your daily health values.
  Open an activity from the list to see its map, synced charts, laps and heart-rate zones.
- **Overview** - totals per year or month and per sport, your records, and your best times over race distances, per year.
- Sessions from the plan can be sent to your Garmin watch as workouts.
- Three color themes, each in light and dark.

![The coach next to the activity list: goals and notes, what changed in the plan, the 4-week calendar and health](docs/screenshots/coach.webp)

It needs [Node.js](https://nodejs.org) 24.2 or newer and [Yarn](https://yarnpkg.com) 4.
[Corepack](https://github.com/nodejs/corepack) gets the Yarn version the project pins: install it with `npm install -g corepack` and run `corepack enable` once.

## Usage

1. Start `serve.command` (double-click it on macOS).
   It builds the app, serves it on <http://localhost:8000> and opens it in the browser.
   The map tiles come from OpenStreetMap, so they need an internet connection.
   Everything else works offline.
2. Click **Sync** to download your activities from Garmin Connect, see [Sync](#sync).
   Or import a Garmin data export, see [Import an export](#import-an-export).
3. Write your goals in the coach and let Claude make a plan, see [Coach](#coach).

![An open activity: summary, the route on the map and the synced heart rate and pace charts](docs/screenshots/activity.webp)

The screenshots show made-up demo data, see [Screenshots](#screenshots).

## Coach

The coach is the home page.
On wide screens it sits next to the activity list, and opening an activity takes its place until you close it with the X button or Esc.
On phones the button with the list icon in the header opens the list.

The coach shows your goals and notes, what changed in the plan, a calendar from last week to three weeks ahead, the season outline, and your health: resting heart rate, HRV, sleep, Body Battery, VO2 max and training load, with charts of the last 8 weeks, 3 months or a year.

- Click **Edit** to write your goals and notes for the coach, such as a race, a target time, or days you can't train.
- Click **Update plan** to have Claude update the plan now.
  A sync also updates it, after it saved the activities and health, when there is something new: activities, health data, changed notes, or a new day.
- Click a session in the calendar for its details.
  On past days, it links to the activity you did.
  Last week's sessions are marked as done (✓), missed (✗) or moved to another day.
  A dot marks the sessions that changed in the last update.
- Click **Send to watch** in a session from today on to have Claude build it as a Garmin workout, schedule it and send it to your watch.
  This needs the [Garmin MCP server](https://github.com/Taxuspt/garmin_mcp) added to Claude Code as `garmin` with `claude mcp add --scope user`, and takes about a minute.

Open Settings (the gear at the top right) to choose who runs the coach, then click **Test** to check that it answers:

- **Claude Code** runs headless, so it must be installed and logged in on this computer.
  The server looks for `claude` on the `PATH`, then in `~/.local/bin`.
  Claude runs without tools in an empty temporary folder and only gets the data the server hands it.
  The data goes to Anthropic.
- **Anthropic API key** sends the data to Anthropic.
- **OpenAI API key** sends the data to OpenAI.
- **Other address** sends the data to any server with an OpenAI-compatible API, such as Ollama, LM Studio or OpenRouter.
  It stays on this computer when the address is on this computer.
  A model with a small context cuts the prompt without an error, so for Ollama set `OLLAMA_CONTEXT_LENGTH` to at least 32768, and for LM Studio load the model with a context length of at least 32k.

The keys are kept in `data/settings.json`, readable only by your user, and never sent to the page or committed.
Without a choice, the coach is Claude Code.
Updating the plan sends your activities of the last 8 weeks, your weekly running of the last year, your health values of the last 4 weeks and their averages over the last 8 weeks, your goals and notes, and the current plan.
The activities are sent with their names, which can contain place names.
The server checks the plan the coach returns and keeps the old plan if it is not valid.
Send to watch always uses Claude Code with the Garmin MCP server, whichever coach you chose.
`yarn coach` updates the plan in the terminal.

## Best efforts

The sync finds the fastest stretch over set distances inside each recording with GPS: 5 km, 10 km, 15 km, half marathon and marathon for runs, 10, 20, 40 and 100 km for rides, and 5, 10 and 20 km for hikes.
The time counts from the start to the end of the stretch, stops included.
A GPS jump can't make a stretch faster, as each step adds at most what the sport's top speed covers in that time.
The Records card on the Overview page shows them for the chosen year, and the Best times by year table shows the best time of every year, with a Run / Ride / Hike switch.
The first sync after an update computes them for all older recordings and shows its progress.

## Sync

The Sync button downloads new activities through the official [Garmin Connect Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api/).

1. Create a key at <https://connect.garmin.com/app/settings/personalApiToken>.
   It expires after at most a year, and Garmin emails you before that.
2. Open Settings (the gear at the top right) and paste the key.
   `GARMIN_API_KEY` in the shell that starts Pacenote still works when no key is saved in Settings.

A sync refreshes the summaries of all activities and downloads the `.fit` file of every activity that has none in `data/fit/` yet.
It works on top of an export or on an empty `data/` folder, so the full history can also come from the API alone.
Running it again only fetches what is new.

The page can't call Garmin's API itself, so the server runs the sync and streams its progress to the page.
The key is kept in `data/settings.json`, readable only by your user, and never sent to the page or committed.
`yarn sync` runs the same sync in the terminal.

## Add files

To add activities from any watch, open Settings and click **Add .fit or .zip files**, or use the same button on the first screen of an empty Pacenote.
Pick several `.fit` files at once, or a `.zip` with many of them.
Each file becomes an activity, or one per session for a multisport file.
A file of an activity that is already here only adds its recording when it has none, so adding the same files twice is safe.
The files of one go can be 200 MB together at most, so add a large export in smaller groups.
For a full Garmin data export, use [`yarn import`](#import-an-export) instead.

## Import an export

Request a data export from Garmin, unpack it, then run:

```sh
yarn import ~/Downloads/<garmin-export-folder>
```

This reads `DI_CONNECT/DI-Connect-Fitness/*summarizedActivities.json`, scans the `.fit` files inside `DI_CONNECT/DI-Connect-Uploaded-Files/*.zip`, matches them to activities by start time (±2 min) and duration, and writes `data/`.
It replaces `data/index.json`, so sync again afterwards to add activities that are newer than the export.

## Development

The app is written in [Svelte](https://svelte.dev) 5 and TypeScript in `src/`, the server and the scripts in TypeScript in `server/`.
Node runs `server/` directly, without a build step.
`yarn build` type-checks both and builds the app with [Vite](https://vite.dev) into `dist/`, which the server serves.

```sh
yarn install
yarn build   # type-check and build
yarn watch   # rebuild the app on every change (no type-check, use `yarn check` for that)
yarn serve   # serve on http://localhost:8000, `--port 8001 --open` to change the port and open the browser
yarn format  # format with Prettier
yarn test   # run the tests in test/
yarn screenshots  # retake the README screenshots, see below
```

`serve.command` also installs the packages and rebuilds before it serves the page.

The server and the scripts read and write `data/` in this folder.
Set `PACENOTE_DATA_DIR` to use another folder instead.

### Screenshots

`yarn screenshots` builds the app, writes made-up demo data into a temporary folder, serves it, and takes the two screenshots in `docs/screenshots/` with headless Chrome, in the dark theme.
The demo data is dated around today, so run it again after a UI change and commit the new pictures.
It never reads `data/`, and it stops without taking any picture if the server returns anything but the demo activities.
It looks for Chrome in the usual places, set `CHROME` to its path if it is somewhere else.

## Layout

- `index.html` - the page Vite builds the app into.
  It applies the saved theme before the first paint.
- `public/favicon.svg` - the logo, copied into `dist/` as is
- `src/` - the app
  - `main.ts` - entry point
  - `App.svelte` - loads the activities, routes between the pages and handles the keyboard shortcuts
  - `route.ts` - the views the URL hash points to
  - `app.css` - the styles shared by several components.
    Each component has its own styles.
  - `themes.css` - the colors of each palette in light and dark
  - `state.svelte.ts` - the activities, the filters, the open activity and the overview settings
  - `data-format.ts` - the format of the files in `data/` and of the sync progress, shared with `server/`
  - `types.ts` - the activity and track types the app works with
  - `data.ts` - reads `data/` and maps its short keys to the readable names in `types.ts`
  - `fit.ts` - decodes a `.fit` file into a track with Garmin's FIT SDK.
    It loads with the first recording, as the SDK is large.
  - `Header.svelte`, `SyncPanel.svelte`, `sync.svelte.ts` - the top bar, and the Sync button with its progress panel
  - `settings/` - the settings page, and `AddFiles.svelte`, the button that adds `.fit` and `.zip` files
  - `theme-core.ts`, `theme.svelte.ts`, `ThemeMenu.svelte` - the palette (Periwinkle, Coral, Cobalt) and the auto, light and dark mode, and the menu to pick them
  - `ActivitiesView.svelte`, `Sidebar.svelte` - the main page: filters and list on the left, and on the right the open activity or, with none open, the coach
  - `sports.ts`, `SportBadge.svelte` - sport groups, icons and per-sport rules (pace or speed, cadence per leg)
  - `icons.ts` - the activity icons
  - `Tooltip.svelte` - the popup the charts show next to the mouse
  - `format.ts` - number, duration, distance, pace and date formatting
  - `days.ts` - local calendar dates as `YYYY-MM-DD`, shared with `server/`
  - `storage.ts` - remembers settings in `localStorage`
  - `dom.ts` - reads the theme colors for the charts and the map
  - `detail/` - activity page: summary, laps, HR zones, and the recording.
    `recording.svelte.ts` keeps the map (`TrackMap.svelte`) and the charts (`Chart.svelte`) in sync.
  - `overview/` - overview page: totals, bar chart, records (`records.ts`) and best times per year (`best-by-year.ts`)
  - `settings/` - the Settings page: the Garmin key (`Settings.svelte`) and the coach card (`CoachCard.svelte`, `coach-label.ts`), with `SecretInput.svelte` for keys.
    `settings-data.svelte.ts` loads and saves the settings and tests the coach.
  - `coach/` - the coach: goals and notes, what changed, the calendar (`calendar.ts`), the phases, and health tiles and charts (`health.ts`).
    `coach-data.svelte.ts` loads the coach files from `data/`, saves the notes and sends sessions to the watch.
  - `workouts.ts` - which sessions can be sent to the watch, and whether a sent one is still up to date
- `server/`
  - `serve.ts` - serves `dist/` and `data/` on 127.0.0.1 and runs the sync when the page asks
  - `upload.ts` - adds the `.fit` and `.zip` files picked in the page → `data/`
  - `sync.ts` - Garmin Connect Personal API → `data/`, then the plan update
  - `health.ts` - daily health values from the Personal API → `data/health.json`
  - `coach.ts` - asks Claude Code for an updated plan → `data/plan.json`
  - `coach-prompt.ts` - the coach's instructions and the data sent to Claude
  - `plan-check.ts` - checks the plan Claude returns, keeps past days safe and works out what changed
  - `ask-coach.ts`, `api-coach.ts`, `coach-error.ts` - ask the coach chosen in Settings: Claude Code or one of the three HTTP providers
  - `claude.ts` - runs Claude Code headless with no tools, or only the Garmin MCP tools it is given
  - `workout.ts`, `workout-prompt.ts` - send a planned session to the watch as a Garmin workout → `data/workouts.json`
  - `import.ts` - Garmin data export → `data/`
  - `garmin-api.ts` - Personal API client
  - `fit-scan.ts` - reads start times, sessions and VO2 max from a `.fit` file
  - `best-efforts.ts` - the fastest stretch over each distance in a recording
  - `data-dir.ts` - reads and writes `data/`
  - `demo-data.ts` - writes made-up demo data around a given day: a year of training, health values, a plan and one recorded run
  - `screenshots.ts` - takes the README screenshots of the demo data with headless Chrome
- `data/index.json` - all activity summaries with their best efforts, with a format version
- `data/health.json` - one entry of health values per day
- `data/coach.json` - your goals and notes for the coach
- `data/plan.json` - the training plan, with Claude's note on what changed and the season phases
- `data/workouts.json` - the sessions sent to the watch, with their Garmin workout ids
- `data/fit/<activityId>.fit` - the original recording of each activity, decoded in the browser at full resolution when the activity is opened.
  The activities of a multisport race (e.g. a triathlon) share one file, and each shows its own session of it.
- `test/` - tests for the server and the app logic, run with `node --test`
- `docs/screenshots/` - the README screenshots, from `yarn screenshots`
- The map uses [Leaflet](https://leafletjs.com) (BSD-2-Clause), the charts [uPlot](https://github.com/leeoniya/uPlot) (MIT), and zips are read with [fflate](https://github.com/101arrowz/fflate) (MIT)
- Activity icons are [Material Symbols](https://github.com/google/material-design-icons) by Google (Apache-2.0), see `src/icons/LICENSE-material-symbols.txt`
- `.fit` files are decoded with Garmin's [FIT JavaScript SDK](https://www.npmjs.com/package/@garmin/fitsdk) (`@garmin/fitsdk`), under Garmin's FIT Protocol License, not an open-source license

## Tips

- ↑/↓ (or j/k) step through the list, `/` focuses search, Esc resets the chart zoom and then closes the activity.
- Drag across any chart to zoom all charts and highlight that stretch on the map.
  Click a lap to zoom to it.
- Links like `http://localhost:8000/#/a/<activityId>` open an activity directly.

## Notes on the data

- Export summary units: distance in cm, durations in ms, speed in 0.1 m/s, elevation in cm, calories in a unit that is ×4.184 kcal.
- Running and walking cadence in `.fit` records and laps is per leg.
  `src/fit.ts` doubles it to steps/min.
- HR zones come from the `.fit` `time_in_zone` message (with bpm limits).
  The summary's `hrTimeInZone_1..5` is the fallback.
- The API summaries have no VO2 max.
  The sync reads it from the undocumented `.fit` message 140 (field 7 × 3.5 / 65536, only when field 29 is non-zero), which matches Garmin's value on every activity checked.

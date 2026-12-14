# More activity sources, a choice of coach, and app settings

## Intent

Pacenote works today for one setup: a Garmin watch, a Garmin Personal API key in an environment variable, and a logged-in Claude Code on the same computer.
Philipp wants other people, with other devices and their own AI accounts, to be able to use it.
So Pacenote needs more ways to get activities in, a choice of which AI runs the coach, and a settings page in the app that helps people set all this up without touching environment variables.

## Goals

- Activities from Polar through its AccessLink API.
- Activities from any watch through `.fit` files the user adds in the app: single files or a zip.
  This covers COROS, Wahoo, Suunto and others, whose APIs are closed to personal use or need a partner approval.
- A choice of who runs the coach:
  - Claude Code with the user's login, as today.
  - Anthropic with an API key.
  - OpenAI with an API key.
  - Any OpenAI-compatible address, which covers local models (Ollama, LM Studio) and services like OpenRouter.
- A settings page where a user sets up their activity sources and their coach, with help text and links for each step, and a way to test that the coach answers.
- Everything that works today keeps working for a Garmin user.

## Non-goals

- Send to watch for anything but Garmin.
  It stays Garmin only, and keeps running through Claude Code with the Garmin MCP server.
- Health data (HRV, sleep, Body Battery) from Polar or other sources.
  Only Garmin has health data for now.
- Direct APIs for Wahoo, COROS, Suunto or Strava.
  Wahoo needs an app approval, COROS a partner contract, Suunto gives no personal access, and Strava does not hand out the original `.fit` files.
  Uploads cover them.
- Importing a full Garmin data export from the app.
  It stays the `npm run import` command.
- Accounts, a hosted version, or several athletes in one Pacenote.
  Each person runs their own Pacenote on their own computer.

## Anti-goals

- A key or token reaching the page, the browser's storage, a URL, a log, or the git repo.
- Health or activity data going to any service the user did not choose.
  No third-party aggregator such as Terra.
- The same activity showing up twice because it came in through two sources.
- A coach that silently produces a worse plan because a provider returned something odd.
  Every provider's answer goes through the same plan checks as today.
- Empty tiles and broken charts for users without health data.

## Constraints

- Pacenote runs locally: the server listens on 127.0.0.1 only, and the page talks only to it.
- No build step for `server/`: Node runs the TypeScript directly.
- New npm dependencies only with a good reason; the AI providers are called with `fetch`.
- `data/` stays the only place for the user's data, and it is never committed.
- Polar AccessLink needs OAuth 2.0: each user registers their own client at Polar's admin site with a redirect address, and signs in once through Polar's login page.
  There is no simple key like Garmin's.
- Polar's AccessLink only returns exercises uploaded in the last 30 days, and only those uploaded after the user connected Pacenote.
  So Polar history starts on the day the user connects, and each sync must run within 30 days of the last one to miss nothing.
- Polar Flow exports single sessions as `.fit` files.
  Its full account export does not seem to contain `.fit` files, so it is not supported (Philipp's decision).

## Approaches

### How activities from a new source come in

- **A. `.fit` as the shared format (chosen).**
  Polar and uploads both deliver `.fit` files.
  One shared piece of code builds the activity summary from the file's session message: sport, start, distance, durations, heart rate, speed, ascent, cadence, power, calories.
  Laps, zones and best times already come from `.fit` files.
  Garmin keeps its richer API summaries (training load, training effect, VO2 max).
  A new brand later only needs a downloader.
- **B. Each source maps its own API summary.**
  More code per brand, and uploads would need approach A anyway.
- **C. A third-party aggregator.**
  Dropped: it costs money and sends everyone's health data through another company.

Philipp picked A.

### How the coach is asked

- **A. Two kinds of providers (chosen).**
  Claude Code with the user's login, as today, which is also the only one that can send to the watch.
  And API providers called directly over HTTP with structured output: Anthropic, OpenAI, and any OpenAI-compatible address.
- **B. Command line tools only** (Claude Code and OpenAI's Codex CLI).
  Local models don't fit, and it depends on outside programs being installed.
- **C. A third-party service.**
  Dropped for the same reason as above.

Philipp picked A.

## Design

### Settings

- `data/settings.json`, written with file mode 0600, holds the choices and the secrets: the Garmin key, the Polar client id, client secret and tokens, the coach provider, its key, address and model.
  _Builder's call, made here:_ a file in `data/` rather than the macOS Keychain, so it works the same on every system and moves with the data.
- The server reads it on every use, so a change applies without a restart.
- The server serves only the app's own files from `data/`: `index.json`, `health.json`, `coach.json`, `plan.json`, `workouts.json` and `fit/<id>.fit`.
  Today it serves any file under `data/`, which would expose `settings.json`.
  _Builder's call, made here._
- `GET /api/settings` returns the choices and, for each secret, only whether it is set and its last 4 characters.
  `PUT /api/settings` changes them.
  An empty value for a secret keeps the stored one, a separate "remove" action clears it.
  Both use the same origin check as the other POSTs.
- `GARMIN_API_KEY` from the environment still works when the settings have no Garmin key, so existing setups and `npm run sync` keep working.
  _Builder's call, made here._
- The page gets a settings view at `#/settings`, opened from a gear button in the header.

```
Settings
─────────────────────────────────────────────
Activities
  Garmin Connect     [key ••••3fa1]  [Remove]   How to get a key ↗
  Polar              [Connect with Polar]       Set up a Polar client first ↗
  Files              [Add .fit or .zip files]   Last added: 12 Dec, 3 files

Coach
  Who runs it        ( ) Claude Code, logged in on this computer
                     ( ) Anthropic API key
                     ( ) OpenAI API key
                     ( ) Other address (Ollama, LM Studio, OpenRouter, ...)
  Key                [••••••••]
  Model              [claude-sonnet-...]
  [Test]             ✓ Answered in 4 s
  What is sent: your activities of the last 8 weeks, ... (as in the README today)
─────────────────────────────────────────────
```

- When nothing is set up yet, the app shows a short first-run message that leads to the settings, instead of an empty list.
  _Builder's call, made here._

### Activities from more than one source

- `Summary` gets a `source` field, `"garmin"`, `"polar"` or `"file"`, for where its summary came from.
  It also gets `sourceIds`, for example `{ garmin: "25383655173", polar: "2AC312F" }`, with the activity's id at each source it came from.
  `DATA_VERSION` goes from 2 to 3.
  Reading a version 2 index sets `source: "garmin"` on every activity and writes it back as version 3, instead of asking the user to import again.
- Ids stay numbers, because the address `#/a/<id>` and `data/fit/<id>.fit` use them.
  Garmin keeps its ids.
  An activity from Polar or a file gets the UTC start time in ms as its id.
  Garmin ids are around 2.5 × 10^10 and start times around 1.8 × 10^12, so they cannot collide.
  _Builder's call, made here._
- The `type` of a non-Garmin activity is a Garmin type key that `src/sports.ts` already knows (`running`, `trail_running`, `treadmill_running`, `cycling`, `indoor_cycling`, `lap_swimming`, `open_water_swimming`, `hiking`, `walking`, `strength_training`, ...), mapped from the `.fit` sport and sub-sport.
  The page then needs no changes for types.
- A sync finds stored activities through `sourceIds`.
  A new activity that no `sourceIds` points to, but that matches a stored one by start time and duration (the same `recordingMismatch` rule the import uses, under 60 s), is the same activity: its source id is added to the stored one's `sourceIds`.
- An activity keeps its id forever, whichever source comes later, so `data/fit/<id>.fit`, the address `#/a/<id>` and the plan's `activityIds` never need to change.
  _Builder's call, made here._
- Garmin's summary fields win over ones built from a file, because they are richer: when Garmin's copy arrives later, its fields replace the stored ones under the old id, and `source` becomes `"garmin"`.
  A file or Polar copy of a stored activity only adds its recording if the stored one has none.
- Fields a `.fit` file does not have (training load, training effect, VO2 max) stay null.
  The coach prompt and the page already handle null values in single activities.
  The training load tile and chart show only when some activities have a load.

### Uploads

- The settings page and the first-run message have an "Add .fit or .zip files" button with a file picker for several files.
- The page sends the files to `POST /api/upload`, which stores them in a temporary folder and then starts an upload run.
  A zip is unpacked on the server with `fflate`, which the import already uses, and every `.fit` inside it is read.
- An upload run works like a sync run: the same child process and runner, only one run (sync or upload) at a time, progress as `SyncEvent`s in the Sync panel, and the plan update at the end.
  Only the run writes `index.json`, as today.
  _Builder's call, made here._
- Each file becomes one activity per session (multisport files already work that way in `fit-scan.ts`), unless it matches a stored activity.
- The run's last message says how many activities were added, how many were already there, and which files could not be read and why.
- Limits: 200 MB per request, so a full Polar Flow export fits.
  _Builder's call, made here._

### Polar

- The settings page says that Polar only hands out the last 30 days, and explains how to export older sessions from Polar Flow as `.fit` files and add them as files.
- The settings page explains the setup in steps: create a client at Polar's AccessLink admin site, enter `http://localhost:<port>/api/polar/callback` as its redirect address, copy the client id and secret into Pacenote, then click "Connect with Polar".
- Connecting sends the user to Polar's login page, and Polar sends them back to the callback, which stores the token and registers the user with AccessLink as Polar requires.
- The Sync button syncs every connected source one after the other, then updates the plan once.
  For Polar it lists the exercises, downloads the `.fit` file of each new one and adds it like an upload.
- When the token is no longer valid, the sync says so and the settings page offers "Connect with Polar" again.

### The coach

- `runClaude` becomes one entry point, for example `askCoach({ systemPrompt, prompt, schema, timeoutMs, what })`, that returns the structured answer or throws an error whose message can be shown as it is.
  The provider comes from the settings.
- The providers:
  - **Claude Code**: today's `runClaude`, unchanged.
  - **Anthropic**: the Messages API with the schema as structured output.
  - **OpenAI**: the Responses API with the schema as a strict JSON schema.
    `PLAN_SCHEMA` already lists every field as required with no extra fields, which strict mode needs.
  - **OpenAI-compatible**: `POST <address>/chat/completions` with `response_format` set to the JSON schema, and the key only if one is set.
    This covers Ollama, LM Studio and OpenRouter.
- Each provider has a default model the builder picks from the providers' current models, and the user can change it.
- Every answer still goes through `checkDraft` and the rest of the plan checks.
- Send to watch keeps using Claude Code with the Garmin MCP server, whatever the coach provider is.
  Its button shows only when Garmin is a source and Claude Code is found; otherwise the session dialog says what it needs.
- The "Test" button on the settings page sends a tiny prompt with a tiny schema and shows the time or the error.
- The settings page and the README say, for each provider, where the data goes: Claude Code and Anthropic send it to Anthropic, OpenAI to OpenAI, and the other address to whatever runs there, which may be this computer.
- `npm run coach` uses the same provider as the app.

### Without health data

- The coach prompt leaves out the health sections when there are no health days, and its instructions say not to expect them.
- The health panel shows only the tiles that have data, and hides itself when there is none.

## How to split the work

Five parts, each its own branch and pull request, in this order:

1. **Settings** - the settings file, `/api/settings`, the settings page and the gear button, with the Garmin key moved in and the environment fallback.
2. **Source-neutral data** - the `source` field and version 3, summaries from `.fit` files, matching across sources, and the coach and health panel without health data.
   Does not depend on part 1, so parts 1 and 2 can be built at the same time.
3. **Coach providers** - `askCoach`, the four providers, the coach part of the settings page, and the Test button.
   Needs part 1.
4. **Uploads** - `/api/upload` and the button.
   Needs parts 1 and 2.
5. **Polar** - connect, callback, tokens and the sync.
   Needs parts 1, 2 and 4's shared "add a `.fit` file" code.

Parts 3 and 4 can be built at the same time.

## Left to the builder

- The default model for each provider, and how the Anthropic structured output is set up (check the current API).
- The exact Polar endpoints and scopes.
- How the Sync button behaves when no source is set up (hidden, or leads to the settings).
- Texts, layout details and error messages, in the style of the app.
- Tests: each part comes with tests like the existing ones, with fake providers and fake HTTP answers, never real calls.

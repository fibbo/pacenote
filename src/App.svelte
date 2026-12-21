<script lang="ts">
  import { onMount } from "svelte";
  import ActivitiesView from "./ActivitiesView.svelte";
  import { startClock } from "./clock.svelte";
  import { loadCoachData } from "./coach/coach-data.svelte";
  import { DataError, loadActivities } from "./data";
  import { openRecording } from "./detail/recording.svelte";
  import Header from "./Header.svelte";
  import Overview from "./overview/Overview.svelte";
  import { loadSettings, settings } from "./settings/settings-data.svelte";
  import AddFiles from "./settings/AddFiles.svelte";
  import Settings from "./settings/Settings.svelte";
  import { canonicalHash, closeByBack, parseRoute, type Route } from "./route";
  import { app, closeActivity, stepThroughList } from "./state.svelte";
  import { save } from "./storage";
  import { initSync } from "./sync.svelte";
  import SyncPanel from "./SyncPanel.svelte";

  interface Problem {
    title: string;
    /** Trusted HTML */
    html?: string;
    text?: string;
  }

  let loaded = $state(false);
  let problem = $state.raw<Problem | null>(null);
  const settingsKnown = $derived(settings.view !== null || !!settings.error);
  const empty = $derived(loaded && !problem && app.activities.length === 0);
  const noSource = $derived(settings.view?.sources.length === 0);

  $effect(() => save("group", app.sport));
  $effect(() => save("year", app.year));
  $effect(() => save("sort", app.sort));
  $effect(() => save("ovMetric", app.overviewMetric));

  /** Loads data/, again after a sync changed it */
  async function load() {
    const hadActivities = app.activities.length > 0;
    const coachData = loadCoachData();
    try {
      app.setActivities(await loadActivities());
      await coachData;
    } catch (error) {
      if (error instanceof DataError)
        problem = { title: error.title, html: error.message };
      else {
        console.error(error);
        problem = {
          title: "Couldn't load your activities",
          text: String(error),
        };
      }
      loaded = true;
      return;
    }
    problem = null;
    loaded = true;
    if (!hadActivities) route();
  }

  let lastRoute: Route["kind"] | null = null;

  function route() {
    const canonical = canonicalHash(location.hash);
    if (canonical) history.replaceState(null, "", canonical);
    const to = parseRoute(location.hash);
    if (to.kind !== "settings") app.settingsReturn = location.hash || "#/";
    if (to.kind === "settings") {
      app.tab = "settings";
      lastRoute = to.kind;
      return;
    }
    if (app.tab === "settings") app.tab = "coach";
    if (!loaded || problem || empty) return;
    app.closeByBack = closeByBack(lastRoute, to, app.closeByBack);
    lastRoute = to.kind;
    if (to.kind === "overview") {
      app.tab = "overview";
      return;
    }
    app.tab = "coach";
    if (to.kind === "activity") {
      app.listOpen = false;
      app.selectedId = to.id;
      app.detailOpen = app.byId.has(to.id);
      return;
    }
    app.detailOpen = false;
    app.selectedId = null;
    app.listOpen = to.kind === "list";
    app.returnTo = to.kind === "list" ? "#/list" : "#/";
  }

  function onKeyDown(e: KeyboardEvent) {
    if (
      e.key === "Escape" &&
      e.target instanceof HTMLElement &&
      e.target.matches("input,select,textarea")
    ) {
      e.target.blur();
      return;
    }
    if (
      problem ||
      empty ||
      e.defaultPrevented ||
      document.querySelector("dialog[open]") ||
      app.tab !== "coach" ||
      (e.target instanceof Element &&
        e.target.matches("input,select,textarea")) ||
      e.metaKey ||
      e.ctrlKey
    )
      return;
    if (e.key === "ArrowDown" || e.key === "j") {
      e.preventDefault();
      stepThroughList(1);
    } else if (e.key === "ArrowUp" || e.key === "k") {
      e.preventDefault();
      stepThroughList(-1);
    } else if (e.key === "Escape") {
      if (openRecording.current?.zoom) openRecording.current.resetZoom();
      else if (app.detailOpen) closeActivity();
    } else if (e.key === "/") {
      e.preventDefault();
      document.querySelector<HTMLInputElement>("#q")?.focus();
    }
  }

  onMount(() => {
    startClock();
    void initSync(load);
    void loadSettings();
    route();
    void load();
  });
</script>

<svelte:window onkeydown={onKeyDown} onhashchange={route} />

<Header showTabs={!problem && !empty} onSync={load} />
<SyncPanel />
{#if problem && app.tab !== "settings"}
  <main class="view">
    <div class="empty">
      <div>
        <h2>{problem.title}</h2>
        <p>
          {#if problem.html}{@html problem.html}{:else}{problem.text}{/if}
        </p>
      </div>
    </div>
  </main>
{:else if empty}
  <main class="view" hidden={app.tab === "settings"}>
    <div class="empty">
      <div hidden={!settingsKnown}>
        {#if noSource || settings.error}
          <h2>Set up Pacenote</h2>
          <p>
            {settings.error ?? "Tell Pacenote where your activities come from."}
          </p>
          <div class="actions">
            <a class="icon-btn" href="#/settings">Open settings</a>
            <AddFiles onChange={load} />
          </div>
        {:else}
          <h2>No activities yet</h2>
          <p>
            Click <b>Sync</b> to download your activities, or add .fit or .zip files
            from any watch.
          </p>
          <div class="actions"><AddFiles onChange={load} /></div>
          <p class="hint">
            For a full Garmin export, use <code>npm run import</code>.
          </p>
        {/if}
      </div>
    </div>
  </main>
{:else if loaded && !problem}
  <ActivitiesView hidden={app.tab !== "coach"} onChange={load} />
  {#if app.tab === "overview"}
    <Overview />
  {/if}
{/if}
{#if app.tab === "settings"}
  <Settings onChange={load} />
{/if}

<style>
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
  }
  .hint {
    margin-top: 16px;
    font-size: 0.9em;
  }
  .empty a.icon-btn {
    text-decoration: none;
  }
</style>

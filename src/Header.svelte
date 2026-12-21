<script lang="ts">
  import { settings } from "./settings/settings-data.svelte";
  import { app, goToActivity, type Tab } from "./state.svelte";
  import { startSync, sync } from "./sync.svelte";
  import { theme } from "./theme.svelte";
  import ThemeMenu from "./ThemeMenu.svelte";

  let { showTabs, onSync }: { showTabs: boolean; onSync: () => void } =
    $props();

  let menuOpen = $state(false);
  let themeButton = $state<HTMLButtonElement>()!;
  let hashBeforeSettings = "#/";

  /** The settings are loaded and no source is set up */
  const noSource = $derived(settings.view?.sources.length === 0);

  function closeMenu(refocus: boolean) {
    menuOpen = false;
    if (refocus) themeButton.focus();
  }

  function openTab(tab: Tab) {
    if (tab === "overview") location.hash = "#/overview";
    else if (app.detailOpen && app.selectedId != null)
      goToActivity(app.selectedId);
    else location.hash = app.returnTo;
  }

  function toggleSettings() {
    if (app.tab !== "settings") hashBeforeSettings = location.hash || "#/";
    location.hash = app.tab === "settings" ? hashBeforeSettings : "#/settings";
  }
</script>

<header class="top">
  <div class="brand">
    <span class="mark"
      ><svg
        width="15"
        height="15"
        viewBox="3.75 3 18 18"
        fill="none"
        stroke="currentColor"
        stroke-width="2.4"
        stroke-linecap="round"
        stroke-linejoin="round"
        ><path d="M6 20V9a5 5 0 0 1 10 0v4" /><path
          d="M12.5 10.5 16 14l3.5-3.5"
        /></svg
      ></span
    >
    <span>Pacenote</span>
  </div>
  <div class="tabs" role="tablist" hidden={!showTabs}>
    <button
      class="tab"
      role="tab"
      aria-selected={app.tab === "coach"}
      onclick={() => openTab("coach")}>Coach</button
    >
    <button
      class="tab"
      role="tab"
      aria-selected={app.tab === "overview"}
      onclick={() => openTab("overview")}>Overview</button
    >
  </div>
  <div class="spacer"></div>
  {#if showTabs && app.tab === "coach"}
    <button
      class="icon-btn"
      id="list-btn"
      title="Activities"
      aria-pressed={app.listOpen}
      onclick={() => (location.hash = app.listOpen ? "#/" : "#/list")}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        ><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></svg
      >
    </button>
  {/if}
  {#if sync.available}
    <button
      class="icon-btn"
      id="sync"
      title={noSource
        ? "Set up where your activities come from"
        : "Download new activities from Garmin Connect"}
      aria-busy={sync.running || undefined}
      onclick={() =>
        noSource ? (location.hash = "#/settings") : startSync(onSync)}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        ><path d="M20 12a8 8 0 1 1-2.34-5.66L20 8.5" /><path
          d="M20 3.5v5h-5"
        /></svg
      >
      <span>Sync</span>
    </button>
  {/if}
  {#if sync.available}
    <button
      class="icon-btn"
      id="settings"
      title="Settings"
      aria-pressed={app.tab === "settings"}
      onclick={toggleSettings}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        ><circle cx="12" cy="12" r="3" /><path
          d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
        /></svg
      >
    </button>
  {/if}
  <div class="theme-wrap">
    <button
      class="icon-btn"
      id="theme"
      title="Theme and mode"
      aria-haspopup="dialog"
      aria-expanded={menuOpen}
      bind:this={themeButton}
      onclick={() => (menuOpen = !menuOpen)}
    >
      {#if theme.mode === "auto"}
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          ><circle cx="12" cy="12" r="8" /><path
            d="M12 4a8 8 0 0 1 0 16z"
            fill="currentColor"
          /></svg
        >
      {:else if theme.mode === "light"}
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          ><circle cx="12" cy="12" r="4" /><path
            d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"
          /></svg
        >
      {:else}
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linejoin="round"
          ><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" /></svg
        >
      {/if}
    </button>
    {#if menuOpen}
      <ThemeMenu anchor={themeButton} onClose={closeMenu} />
    {/if}
  </div>
</header>

<style>
  .theme-wrap {
    position: relative;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 0 16px;
    height: 52px;
    flex: none;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
  }
  .brand {
    font-weight: 650;
    letter-spacing: -0.01em;
    display: flex;
    align-items: center;
    gap: 8px;
    white-space: nowrap;
  }
  .mark {
    width: 24px;
    height: 24px;
    border-radius: 7px;
    display: grid;
    place-items: center;
    color: #fff;
    background: linear-gradient(160deg, var(--brand-top), var(--brand-bottom));
    box-shadow: inset 0 1px 0 #ffffff30;
  }
  .tabs {
    display: flex;
    gap: 4px;
  }
  .tab {
    border: 0;
    background: none;
    padding: 6px 12px;
    border-radius: 8px;
    cursor: pointer;
    color: var(--text-2);
  }
  .tab:hover {
    background: var(--surface-2);
  }
  .tab[aria-selected="true"] {
    background: var(--surface-2);
    color: var(--text);
    font-weight: 600;
  }
  .spacer {
    flex: 1;
  }
  #list-btn {
    display: none;
  }
  #list-btn[aria-pressed="true"],
  #settings[aria-pressed="true"] {
    background: var(--surface-2);
    color: var(--text);
  }
  #sync[aria-busy="true"] svg {
    animation: spin 1s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    #sync[aria-busy="true"] svg {
      animation: none;
    }
  }
  @media (max-width: 760px) {
    .top {
      gap: 8px;
      padding: 0 12px;
    }
    .brand span:not(.mark) {
      display: none;
    }
    .tabs {
      gap: 2px;
    }
    .tab {
      padding: 6px 10px;
    }
    #list-btn {
      display: inline-flex;
    }
    /* Make room for the tabs: the button shows only its icon */
    #sync span {
      display: none;
    }
  }
</style>

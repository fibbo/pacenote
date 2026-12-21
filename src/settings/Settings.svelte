<!-- The settings page: the Garmin Connect key, adding files and the coach. -->
<script lang="ts">
  import { app } from "../state.svelte";
  import AddFiles from "./AddFiles.svelte";
  import CoachCard from "./CoachCard.svelte";
  import SecretInput from "./SecretInput.svelte";
  import { updateSettings, settings } from "./settings-data.svelte";

  const KEY_URL = "https://connect.garmin.com/app/settings/personalApiToken";

  let { onChange }: { onChange: () => void } = $props();

  let draft = $state("");
  let busy = $state(false);
  let error = $state("");

  const garmin = $derived(settings.view?.garmin);
  const fromFiles = $derived(
    app.activities.filter((a) => a.source === "file").length,
  );

  async function change(update: Parameters<typeof updateSettings>[0]) {
    busy = true;
    error = "";
    try {
      await updateSettings(update);
      draft = "";
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }
</script>

<main class="view st">
  <div class="st-inner">
    <h1>Settings</h1>
    {#if settings.error && !garmin}
      <p class="error">{settings.error}</p>
    {/if}
    {#if garmin}
      <div class="card">
        <div class="card-h"><h2>Activities</h2></div>
        <div class="card-b">
          <form
            onsubmit={(e) => {
              e.preventDefault();
              void change({ garmin: { apiKey: draft } });
            }}
          >
            <div class="row-h">
              <h3>Garmin Connect</h3>
              <span class="state">
                {#if garmin.apiKey.set}
                  Key ••••{garmin.apiKey.last4}
                {:else if garmin.fromEnv}
                  Using GARMIN_API_KEY from the environment. A key saved here
                  takes its place.
                {:else}
                  Not set
                {/if}
              </span>
            </div>
            <div class="buttons">
              <SecretInput
                label="Garmin Connect key"
                placeholder={garmin.apiKey.set || garmin.fromEnv
                  ? "Paste a new key"
                  : "Paste your key"}
                bind:value={draft}
                disabled={busy}
              />
              <button
                class="icon-btn"
                type="submit"
                disabled={busy || !draft.trim()}>Save</button
              >
              {#if garmin.apiKey.set}
                <button
                  class="icon-btn"
                  type="button"
                  disabled={busy}
                  onclick={() => change({ remove: ["garmin.apiKey"] })}
                  >Remove</button
                >
              {/if}
            </div>
            {#if error}<p class="error">{error}</p>{/if}
            <p class="muted">
              <a href={KEY_URL} target="_blank" rel="noreferrer"
                >How to get a key ↗</a
              >
              <br />
              It expires after at most a year. Garmin emails you before that.
            </p>
          </form>
          <div class="files">
            <div class="row-h">
              <h3>Files</h3>
              {#if fromFiles}
                <span class="state"
                  >{fromFiles}
                  {fromFiles === 1 ? "activity" : "activities"} from files</span
                >
              {/if}
            </div>
            <div class="buttons"><AddFiles {onChange} /></div>
            <p class="muted">
              From any watch: COROS, Wahoo, Suunto, Polar Flow exports and
              others. A .zip of many files works too.
            </p>
          </div>
        </div>
      </div>
      <CoachCard />
    {/if}
  </div>
</main>

<style>
  .st {
    overflow-y: auto;
  }
  .st-inner {
    max-width: 760px;
    margin: 0 auto;
    padding: 20px 24px 48px;
    display: grid;
    gap: 16px;
  }
  h1 {
    margin: 0;
    font-size: 20px;
    letter-spacing: -0.01em;
  }
  h3 {
    margin: 0;
    font-size: 14px;
  }
  .files {
    display: grid;
    gap: 10px;
    margin-top: 16px;
    padding-top: 16px;
    border-top: 1px solid var(--border);
  }
  .row-h {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 12px;
  }
  @media (max-width: 760px) {
    .st-inner {
      padding: 12px 16px 40px;
    }
  }
</style>

<!-- The goals and notes for the coach, with Edit and Update plan. -->
<script lang="ts">
  import { tick } from "svelte";
  import { sync } from "../sync.svelte";
  import { coach, saveNotes, updatePlan } from "./coach-data.svelte";

  let { onChange }: { onChange: () => void } = $props();

  const MAX_NOTES = 10_000;

  let editing = $state(false);
  let draft = $state("");
  let saving = $state(false);
  let error = $state("");
  let textarea = $state<HTMLTextAreaElement>();

  const notes = $derived(coach.notes?.notes.trim() ?? "");

  async function edit() {
    draft = coach.notes?.notes ?? "";
    error = "";
    editing = true;
    await tick();
    textarea?.focus();
  }

  async function save() {
    saving = true;
    error = "";
    try {
      await saveNotes(draft);
      editing = false;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      saving = false;
    }
  }
</script>

<div class="card">
  <div class="card-h"><h2>Goals and notes</h2></div>
  <div class="card-b">
    {#if editing}
      <textarea
        bind:this={textarea}
        bind:value={draft}
        maxlength={MAX_NOTES}
        rows="6"
        aria-label="Goals and notes"
        placeholder="Your goals, races, and days you can't train"
        disabled={saving}></textarea>
      {#if error}<p class="error">{error}</p>{/if}
      <div class="buttons">
        <button class="icon-btn" onclick={save} disabled={saving}>Save</button>
        <button
          class="icon-btn"
          onclick={() => (editing = false)}
          disabled={saving}>Cancel</button
        >
      </div>
    {:else}
      {#if notes}
        <div class="notes">{notes}</div>
      {:else}
        <p class="muted">
          No goals yet. Click Edit to tell the coach what you train for.
        </p>
      {/if}
      <div class="buttons">
        <button class="icon-btn" onclick={edit} disabled={!sync.available}
          >Edit</button
        >
        <button
          class="icon-btn"
          title="Have Claude update the plan now"
          onclick={() => updatePlan(onChange)}
          disabled={!sync.available || sync.running}>Update plan</button
        >
      </div>
    {/if}
  </div>
</div>

<style>
  .card {
    display: flex;
    flex-direction: column;
  }
  .card-b {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .notes {
    background: var(--surface-2);
    border-radius: 8px;
    padding: 8px 10px;
    white-space: pre-line;
    overflow-wrap: break-word;
    color: var(--text-2);
  }
  .muted {
    margin: 0;
    font-size: 13px;
    color: var(--muted);
  }
  textarea {
    font: inherit;
    color: inherit;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px 10px;
    resize: vertical;
    min-height: 110px;
    width: 100%;
  }
  textarea:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .error {
    margin: 0;
    color: var(--bad);
    font-size: 13px;
  }
  .buttons {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .icon-btn:disabled {
    opacity: 0.55;
    cursor: default;
  }
</style>

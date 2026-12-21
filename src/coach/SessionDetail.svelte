<!-- The details of a planned session, in a dialog. Esc or a click outside closes it. -->
<script lang="ts">
  import { onMount } from "svelte";
  import type { PlanSession } from "../data-format";
  import { clock } from "../clock.svelte";
  import { MONTHS, WEEKDAYS } from "../format";
  import SportBadge from "../SportBadge.svelte";
  import { SPORTS } from "../sports";
  import { app } from "../state.svelte";
  import { load, save } from "../storage";
  import { settings } from "../settings/settings-data.svelte";
  import { sync } from "../sync.svelte";
  import { canSend, sessionHash } from "../workouts";
  import { coach, sendToWatch } from "./coach-data.svelte";

  let {
    session: s,
    date,
    onclose,
  }: { session: PlanSession; date: string; onclose: () => void } = $props();

  let dialog: HTMLDialogElement;

  const STATUS = { done: "Done", missed: "Missed", moved: "Moved" };

  const sportLabel = $derived(
    SPORTS.find((sport) => sport.key === s.sport)?.label ?? "Other",
  );
  const details = $derived(
    [
      ["Warm-up", s.warmup],
      ["Main set", s.main],
      ["Cool-down", s.cooldown],
      ["Why", s.why],
    ].filter(([, text]) => text),
  );
  const activities = $derived(
    s.activityIds.map((id) => ({ id, name: app.byId.get(id)?.name ?? id })),
  );

  let travel = $state(load("send-travel", true));
  const sendable = $derived(canSend(s, date, clock.today));
  const canWatch = $derived(
    !!settings.view?.sources.includes("garmin") &&
      !!settings.view.coach.claudeCode.found,
  );
  const sent = $derived(coach.workouts[s.id] ?? null);
  const changed = $derived(sent && sent.sessionHash !== sessionHash(s, date));
  const sending = $derived(coach.sending === s.id);
  const sendError = $derived(
    coach.sendError?.id === s.id
      ? coach.sendError.text
      : sent?.error
        ? `The workout could not be sent. ${sent.error}`
        : null,
  );

  function sentDay(iso: string) {
    const d = new Date(iso);
    return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  }

  function formatDay(day: string) {
    const d = new Date(`${day}T00:00:00Z`);
    return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  }

  onMount(() => dialog.showModal());
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="session-title"
  {onclose}
  onclick={(e) => e.target === dialog && dialog.close()}
>
  <div class="inner">
    <div class="head">
      <SportBadge sport={s.sport} />
      <div class="title">
        <h2 id="session-title">{s.title}</h2>
        <div class="sub">
          {sportLabel} · {formatDay(date)}{#if s.status}
            · {STATUS[s.status]}{#if s.status === "moved" && s.movedTo}
              to {formatDay(s.movedTo)}{/if}{/if}
        </div>
      </div>
      <button class="close" aria-label="Close" onclick={() => dialog.close()}>
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg
        >
      </button>
    </div>
    <div class="facts">
      <div><span>Time</span><b class="num">{s.minutes} min</b></div>
      {#if s.km != null}
        <div><span>Distance</span><b class="num">{s.km} km</b></div>
      {/if}
      {#if s.intensity}
        <div><span>Intensity</span><b>{s.intensity}</b></div>
      {/if}
    </div>
    <dl>
      {#each details as [label, text] (label)}
        <dt>{label}</dt>
        <dd>{text}</dd>
      {/each}
    </dl>
    {#if activities.length}
      <div class="done">
        <span>{activities.length === 1 ? "Activity" : "Activities"}</span>
        {#each activities as a (a.id)}
          <a href="#/a/{a.id}">{a.name}</a>
        {/each}
      </div>
    {/if}
    {#if sendable || sent}
      <div class="watch">
        {#if sendError}
          <p class="error">{sendError}</p>
        {:else if sent && changed}
          <p class="state">Changed since it was sent</p>
        {:else if sent}
          <p class="state">On the watch since {sentDay(sent.sentAt)}</p>
          {#if sent.steps.length}
            <ol>
              {#each sent.steps as step, i (i)}<li>{step}</li>{/each}
            </ol>
          {/if}
        {/if}
        {#if sendable && !canWatch}
          <p class="state">
            Sending to the watch needs Garmin Connect and Claude Code on this
            computer.
          </p>
        {:else if sendable}
          <label class="travel">
            <input
              type="checkbox"
              bind:checked={travel}
              onchange={() => save("send-travel", travel)}
              disabled={sending}
            />
            Start with an open warm-up (ends on lap)
          </label>
          <div>
            <button
              class="icon-btn"
              onclick={() => sendToWatch(s.id, travel)}
              disabled={!sync.available || coach.sending !== null}
              title={coach.sending !== null && !sending
                ? "Another session is being sent"
                : undefined}
            >
              {#if sending}
                Sending... (about a minute)
              {:else if sendError}
                Try again
              {:else if sent}
                Send again
              {:else}
                Send to watch
              {/if}
            </button>
          </div>
        {/if}
      </div>
    {/if}
  </div>
</dialog>

<style>
  dialog {
    padding: 0;
    width: min(460px, calc(100vw - 32px));
    max-height: calc(100vh - 64px);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 8px 32px #0000002e;
  }
  dialog::backdrop {
    background: #0000004d;
  }
  .inner {
    padding: 16px 18px 18px;
    display: grid;
    gap: 14px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .title {
    flex: 1;
    min-width: 0;
  }
  h2 {
    font-size: 17px;
    margin: 0;
    letter-spacing: -0.01em;
    overflow-wrap: break-word;
  }
  .sub {
    font-size: 13px;
    color: var(--muted);
  }
  .close {
    border: 0;
    background: none;
    color: var(--muted);
    cursor: pointer;
    width: 28px;
    height: 28px;
    align-self: flex-start;
    display: grid;
    place-items: center;
    border-radius: 6px;
  }
  .close:hover {
    background: var(--surface-2);
    color: var(--text);
  }
  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 24px;
  }
  .facts div,
  .done {
    display: flex;
    flex-direction: column;
  }
  .facts span,
  .done span,
  dt {
    font-size: 12px;
    color: var(--muted);
  }
  .facts b {
    font-size: 15px;
    font-weight: 600;
  }
  dl {
    margin: 0;
    display: grid;
    gap: 2px;
  }
  dl:empty {
    display: none;
  }
  dd {
    margin: 0 0 8px;
    color: var(--text-2);
    overflow-wrap: break-word;
  }
  dd:last-child {
    margin-bottom: 0;
  }
  .done a {
    color: var(--accent);
    text-decoration: none;
  }
  .done a:hover {
    text-decoration: underline;
  }
  .watch {
    display: grid;
    gap: 8px;
    padding-top: 14px;
    border-top: 1px solid var(--border);
  }
  .watch p {
    margin: 0;
    font-size: 13px;
  }
  .state {
    color: var(--muted);
  }
  .error {
    color: var(--bad);
    overflow-wrap: break-word;
  }
  ol {
    margin: 0;
    padding-left: 20px;
    color: var(--text-2);
  }
  .travel {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--text-2);
    cursor: pointer;
  }
  .travel input {
    margin: 0;
    accent-color: var(--accent);
  }
  .icon-btn:disabled {
    opacity: 0.55;
    cursor: default;
  }
</style>

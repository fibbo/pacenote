<!-- "What changed": Claude's note on the last plan update, or the state of the update that is going. -->
<script lang="ts">
  import { clock } from "../clock.svelte";
  import { addDays, daysBetween, todayLocal } from "../days";
  import { MONTHS, pad2, WEEKDAYS } from "../format";
  import { coach } from "./coach-data.svelte";

  const plan = $derived(coach.plan);
  const status = $derived(coach.planStatus);

  /** "today 08:12", "yesterday 23:59", "Mon 08:12" within a week, else "7 Dec 08:12" */
  function relativeTime(iso: string): string {
    const date = new Date(iso);
    const day = todayLocal(date);
    const today = clock.today;
    const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
    if (day === today) return `today ${time}`;
    if (day === addDays(today, -1)) return `yesterday ${time}`;
    if (daysBetween(day, today) < 7)
      return `${WEEKDAYS[date.getDay()]} ${time}`;
    const year =
      day.slice(0, 4) === today.slice(0, 4) ? "" : ` ${date.getFullYear()}`;
    return `${date.getDate()} ${MONTHS[date.getMonth()]}${year} ${time}`;
  }
</script>

<div class="card">
  <div class="card-h"><h2>What changed</h2></div>
  <div class="card-b">
    {#if status.state === "updating"}
      <p class="status">Updating plan...</p>
    {:else if status.state === "failed"}
      <p class="status failed">The plan was not updated: {status.text}</p>
    {/if}
    {#if plan}
      <div class="note">
        <div class="who" aria-hidden="true">C</div>
        <div>
          <b>{plan.note.title}</b>
          <span class="when">· updated {relativeTime(plan.generated)}</span>
          <p>{plan.note.text}</p>
        </div>
      </div>
    {:else if status.state !== "updating"}
      <p class="muted">
        No plan yet. Write your goals, then click Update plan.
      </p>
    {/if}
  </div>
</div>

<style>
  .card-b {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .note {
    display: flex;
    gap: 12px;
    align-items: flex-start;
  }
  .who {
    flex: none;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: linear-gradient(160deg, var(--brand-top), var(--brand-bottom));
    color: #fff;
    display: grid;
    place-items: center;
    font-weight: 700;
    font-size: 12px;
  }
  .when {
    color: var(--muted);
    font-size: 13px;
    white-space: nowrap;
  }
  .note p {
    margin: 4px 0 0;
    color: var(--text-2);
    overflow-wrap: break-word;
  }
  p {
    margin: 0;
  }
  .status {
    color: var(--text-2);
    font-weight: 600;
  }
  .failed {
    color: var(--bad);
    font-weight: 400;
    overflow-wrap: break-word;
  }
  .muted {
    color: var(--muted);
    font-size: 13px;
  }
</style>

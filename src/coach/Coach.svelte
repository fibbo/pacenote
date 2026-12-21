<!-- The coach, shown next to the list when no activity is open: goals and notes, what changed in the plan, the next 4 weeks and health. -->
<script lang="ts">
  import { clock } from "../clock.svelte";
  import { app } from "../state.svelte";
  import { buildCalendar } from "./calendar";
  import Calendar from "./Calendar.svelte";
  import ChangeNote from "./ChangeNote.svelte";
  import { coach } from "./coach-data.svelte";
  import GoalsCard from "./GoalsCard.svelte";
  import HealthPanel from "./HealthPanel.svelte";
  import PhaseBar from "./PhaseBar.svelte";

  let { onChange }: { onChange: () => void } = $props();

  const today = $derived(clock.today);
  const weeks = $derived(buildCalendar(coach.plan, app.activities, today));
</script>

<div class="co">
  <div class="co-inner">
    <div class="co-top">
      <GoalsCard {onChange} />
      <ChangeNote />
    </div>
    <div class="card">
      <div class="card-h"><h2>Next 4 weeks</h2></div>
      <div class="card-b">
        <Calendar {weeks} hasPlan={!!coach.plan} />
        {#if coach.plan?.phases.length}
          <PhaseBar phases={coach.plan.phases} {today} />
        {/if}
      </div>
    </div>
    <HealthPanel {today} />
  </div>
</div>

<style>
  .co-inner {
    max-width: 1180px;
    margin: 0 auto;
    padding: 20px 24px 48px;
    display: grid;
    gap: 16px;
    grid-template-columns: minmax(0, 1fr);
  }
  .co-inner > * {
    min-width: 0;
  }
  .co-top {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.6fr);
    gap: 16px;
  }
  @media (max-width: 760px) {
    .co-inner {
      padding: 12px 16px 40px;
    }
    .co-top {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>

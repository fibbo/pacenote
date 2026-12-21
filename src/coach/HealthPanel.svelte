<!-- Health: today's values against the last weeks, and charts of the trends. -->
<script lang="ts">
  import type { Day } from "../days";
  import { pad2 } from "../format";
  import { app } from "../state.svelte";
  import { load, save } from "../storage";
  import { coach } from "./coach-data.svelte";
  import {
    chartsWithData,
    hasHealthData,
    healthSeries,
    healthTiles,
    type Range,
  } from "./health";
  import HealthChart from "./HealthChart.svelte";

  let { today }: { today: Day } = $props();

  const RANGES: [Range, string][] = [
    ["8w", "8 weeks"],
    ["3m", "3 months"],
    ["1y", "1 year"],
  ];

  let range = $state<Range>(load("healthRange", "8w"));
  $effect(() => save("healthRange", range));

  const tiles = $derived(healthTiles(coach.health, app.activities, today));
  const series = $derived(
    healthSeries(coach.health, app.activities, today, range),
  );

  const shown = $derived(chartsWithData(series, app.activities));
  const hasData = $derived(hasHealthData(coach.health, app.activities));
  const chartCount = $derived(Object.values(shown).filter(Boolean).length);

  /** Columns the last tile takes so that it fills its row */
  const lastSpan = (columns: number) =>
    columns - ((tiles.length - 1) % columns);

  function hours(h: number) {
    const minutes = Math.round(h * 60);
    return `${Math.floor(minutes / 60)}:${pad2(minutes % 60)} h`;
  }
</script>

{#if hasData}
  <div class="card">
    <div class="card-h">
      <h2>Health</h2>
      <div class="seg" role="group" aria-label="Chart range">
        {#each RANGES as [key, label] (key)}<button
            aria-pressed={key === range}
            onclick={() => (range = key)}>{label}</button
          >{/each}
      </div>
    </div>
    {#if tiles.length > 0}
      <div class="tiles-clip">
        <div
          class="tiles"
          style:--cols-wide={Math.min(tiles.length, 6)}
          style:--cols-mid={Math.min(tiles.length, 3)}
          style:--cols-narrow={Math.min(tiles.length, 2)}
          style:--span-wide={lastSpan(Math.min(tiles.length, 6))}
          style:--span-mid={lastSpan(Math.min(tiles.length, 3))}
          style:--span-narrow={lastSpan(Math.min(tiles.length, 2))}
        >
          {#each tiles as tile (tile.key)}
            <div class="tile">
              <div class="l">{tile.label}</div>
              <div class="v num">
                {tile.value}{#if tile.unit}<small>{tile.unit}</small>{/if}
              </div>
              {#if tile.note}<div class="c {tile.trend}">{tile.note}</div>{/if}
            </div>
          {/each}
        </div>
      </div>
    {/if}
    {#if chartCount > 0}
      <div
        class="card-b charts"
        style:--cols-wide={Math.min(chartCount, 4)}
        style:--cols-mid={Math.min(chartCount, 2)}
      >
        {#if shown.rhr}
          <HealthChart
            name="Resting HR"
            dates={series.dates}
            values={series.rhr}
            colorVar="--hr"
            format={(v) => `${Math.round(v)} bpm`}
          />
        {/if}
        {#if shown.hrv}
          <HealthChart
            name="HRV"
            dates={series.dates}
            values={series.hrv}
            band={{ low: series.hrvLow, high: series.hrvHigh }}
            colorVar="--cadence"
            format={(v) => `${Math.round(v)} ms`}
          />
        {/if}
        {#if shown.sleep}
          <HealthChart
            name="Sleep"
            dates={series.dates}
            values={series.sleepHours}
            colorVar="--pace"
            format={hours}
          />
        {/if}
        {#if shown.load}
          <HealthChart
            name="Training load"
            dates={series.dates}
            values={series.load}
            colorVar="--power"
            format={(v) => String(Math.round(v))}
            bars
          />
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .seg {
    margin-left: auto;
  }
  .tiles-clip {
    overflow: hidden;
    margin-top: 8px;
  }
  .tiles {
    grid-template-columns: repeat(var(--cols-wide), minmax(0, 1fr));
    margin: 0 -1px -1px 0;
  }
  .tile,
  .tile:last-child {
    border-right: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
  }
  .tile:last-child {
    grid-column: span var(--span-wide);
  }
  .c {
    font-size: 12px;
    color: var(--muted);
  }
  .c.good {
    color: var(--ok);
  }
  .c.bad {
    color: var(--bad);
  }
  .charts {
    display: grid;
    grid-template-columns: repeat(var(--cols-wide), minmax(0, 1fr));
    gap: 12px;
    border-top: 1px solid var(--border);
    padding-top: 16px;
  }
  @media (max-width: 1100px) {
    .tiles {
      grid-template-columns: repeat(var(--cols-mid), minmax(0, 1fr));
    }
    .tile:last-child {
      grid-column: span var(--span-mid);
    }
  }
  @media (max-width: 1000px) {
    .charts {
      grid-template-columns: repeat(var(--cols-mid), minmax(0, 1fr));
    }
  }
  @media (max-width: 600px) {
    .tiles {
      grid-template-columns: repeat(var(--cols-narrow), minmax(0, 1fr));
    }
    .tile:last-child {
      grid-column: span var(--span-narrow);
    }
    .charts {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>

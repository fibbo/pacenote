// Has the server sync with Garmin Connect, and keeps the progress for the sync panel.
import { coach } from "./coach/coach-data.svelte";
import type { SyncEvent } from "./data-format";
import { coachLabel } from "./settings/coach-label";
import { settings } from "./settings/settings-data.svelte";

const HIDE_AFTER_MS = 5000;

export type PanelKind = "busy" | "done" | "error";

export const sync = $state({
  /** The page is served by server/serve.ts, which can sync */
  available: false,
  running: false,
  /** The run only updates the plan */
  planOnly: false,
  /** Sync was clicked during a plan update: a sync starts when it ends */
  queued: false,
  /** How the plan step of the run ended, null until it did */
  planResult: null as "updated" | "unchanged" | "failed" | null,
  /** The panel can be closed while the sync goes on */
  panelOpen: false,
  panel: null as {
    kind: PanelKind;
    text: string;
    /** 0 to 1, null when unknown */
    progress: number | null;
  } | null,
});

let hideTimer: ReturnType<typeof setTimeout> | undefined;
/** Closed during the sync: progress doesn't open it again, the end does */
let closedWhileBusy = false;

function showPanel(
  kind: PanelKind,
  text: string,
  progress: number | null = null,
) {
  clearTimeout(hideTimer);
  sync.panel = { kind, text, progress };
  if (kind !== "busy" || !closedWhileBusy) sync.panelOpen = true;
  if (kind === "done") hideTimer = setTimeout(hidePanel, HIDE_AFTER_MS);
}

export function hidePanel() {
  clearTimeout(hideTimer);
  sync.panelOpen = false;
  closedWhileBusy = sync.running;
}

function showEvent(event: SyncEvent) {
  if (event.type === "progress")
    showPanel(
      "busy",
      `${event.done} of ${event.total} · ${event.text}`,
      event.done / event.total,
    );
  else if (event.type === "status") showPanel("busy", event.text);
  else if (event.type === "done" || event.type === "error")
    showPanel(event.type, event.text);
  else if (event.type === "plan") {
    coach.planStatus =
      event.state === "updating" || event.state === "failed"
        ? { state: event.state, text: event.text }
        : { state: null, text: "" };
    sync.planResult = event.state === "updating" ? null : event.state;
    if (event.state === "updating")
      showPanel(
        "busy",
        `${settings.view ? coachLabel(settings.view.coach) : "Claude Code"} is working on it. This can take a few minutes.`,
      );
  }
}

/** The JSON lines of a streamed response, as they arrive */
async function* readEvents(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader(),
    decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (line) yield JSON.parse(line) as SyncEvent;
    }
  }
}

/**
 * Starts a sync, or only the plan update, or follows the run that is going.
 * A sync asked for during a plan update starts when it ends.
 * `onChange` runs when the run changed data/.
 */
export async function startSync(onChange: () => void, only?: "plan") {
  closedWhileBusy = false;
  if (sync.running) {
    if (!only && sync.planOnly) sync.queued = true;
    sync.panelOpen = true;
    return;
  }
  sync.running = true;
  sync.planOnly = only === "plan";
  sync.planResult = null;
  showPanel("busy", "Starting");
  let last: SyncEvent | null = null;
  try {
    const response = await fetch(only ? `api/sync?only=${only}` : "api/sync", {
      method: "POST",
    });
    if (!response.ok || !response.body)
      throw new Error(`HTTP ${response.status}`);
    for await (const event of readEvents(response.body)) {
      // The run may be one that was going already
      if (!last) sync.planOnly = event.type === "plan";
      last = event;
      showEvent(event);
      if (event.type === "saved") onChange();
    }
    if (last?.type !== "done" && last?.type !== "error")
      throw new Error("The response ended early");
  } catch (error) {
    console.error("Sync:", error);
    last = null;
    const text =
      "Lost the connection to the Pacenote server. Is it still running?";
    showPanel("error", text);
    if (coach.planStatus.state === "updating")
      coach.planStatus = { state: "failed", text };
  } finally {
    sync.running = false;
  }
  if (last?.type === "done" && last.changed) onChange();
  if (sync.queued) {
    sync.queued = false;
    void startSync(onChange);
  }
}

/** Shows the Sync button when the server can sync, and follows a sync that is already running. */
export async function initSync(onChange: () => void) {
  let status: { running: boolean };
  try {
    const response = await fetch("api/sync", { cache: "no-store" });
    if (!response.ok) return;
    status = await response.json();
  } catch {
    return;
  }
  sync.available = true;
  if (status.running) void startSync(onChange);
}

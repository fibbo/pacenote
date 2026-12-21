// The settings as the server shows them: no secrets, only whether a key is set and its last 4 characters.
import type { SettingsUpdate, SettingsView } from "../data-format";

export const settings = $state({
  view: null as SettingsView | null,
  error: null as string | null,
});

async function request(init?: RequestInit): Promise<SettingsView> {
  let response: Response;
  try {
    response = await fetch("api/settings", { cache: "no-store", ...init });
  } catch {
    throw new Error(
      "Lost the connection to the Pacenote server. Is it still running?",
    );
  }
  if (!response.ok)
    throw new Error(
      (await response.text()) || `The server returned HTTP ${response.status}`,
    );
  return (await response.json()) as SettingsView;
}

export async function loadSettings() {
  try {
    settings.view = await request();
    settings.error = null;
  } catch (error) {
    settings.error = error instanceof Error ? error.message : String(error);
  }
}

/** Throws an Error with the server's text when the update is refused */
export async function updateSettings(update: SettingsUpdate) {
  settings.view = await request({
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
  });
  settings.error = null;
}

export type CoachTest = { ok: true; ms: number } | { ok: false; error: string };

/** Asks the saved coach for a tiny answer */
export async function testCoach(): Promise<CoachTest> {
  try {
    const response = await fetch("api/coach/test", { method: "POST" });
    if (!response.ok)
      return {
        ok: false,
        error:
          (await response.text()) ||
          `The server returned HTTP ${response.status}`,
      };
    return (await response.json()) as CoachTest;
  } catch {
    return {
      ok: false,
      error: "Lost the connection to the Pacenote server. Is it still running?",
    };
  }
}

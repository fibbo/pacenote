// The local day, which moves on at midnight while the app stays open.
import { msUntilNextDay, todayLocal } from "./days";

export const clock = $state({ today: todayLocal() });

let timer: ReturnType<typeof setTimeout> | undefined;

function tick() {
  const today = todayLocal();
  if (today !== clock.today) clock.today = today;
  clearTimeout(timer);
  // A second late, so the timer can't fire just before midnight
  timer = setTimeout(tick, msUntilNextDay(new Date()) + 1000);
}

/** Timers pause while the computer sleeps, so the day is also checked when the page is shown again. */
export function startClock() {
  tick();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) tick();
  });
  window.addEventListener("focus", tick);
}

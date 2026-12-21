// The views the URL hash can point to.
export type Route =
  | { kind: "home" }
  | { kind: "list" }
  | { kind: "activity"; id: number }
  | { kind: "overview" }
  | { kind: "settings" };

export function parseRoute(hash: string): Route {
  if (hash.startsWith("#/overview")) return { kind: "overview" };
  if (hash.startsWith("#/settings")) return { kind: "settings" };
  if (hash.startsWith("#/list")) return { kind: "list" };
  const match = hash.match(/^#\/a\/(\d+)/);
  if (match) return { kind: "activity", id: Number(match[1]) };
  return { kind: "home" };
}

/** The hash an old one should be replaced with, or null */
export function canonicalHash(hash: string): string | null {
  return hash.startsWith("#/coach") ? "#/" : null;
}

/**
 * Whether closing the activity of `next` should go back in history:
 * only when it was opened from home or the list, also after stepping
 * between activities (which replaces the history entry).
 */
export function closeByBack(
  prev: Route["kind"] | null,
  next: Route,
  current: boolean,
): boolean {
  if (next.kind !== "activity") return false;
  if (prev === "activity") return current;
  return prev === "home" || prev === "list";
}

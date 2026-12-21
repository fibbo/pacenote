import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalHash, closeByBack, parseRoute } from "../src/route.ts";

test("the empty hash and #/ are home", () => {
  assert.deepEqual(parseRoute(""), { kind: "home" });
  assert.deepEqual(parseRoute("#/"), { kind: "home" });
});

test("#/coach is home and is replaced by #/", () => {
  assert.deepEqual(parseRoute("#/coach"), { kind: "home" });
  assert.equal(canonicalHash("#/coach"), "#/");
  assert.equal(canonicalHash("#/"), null);
});

test("#/list, #/overview and #/a/<id>", () => {
  assert.deepEqual(parseRoute("#/list"), { kind: "list" });
  assert.deepEqual(parseRoute("#/overview"), { kind: "overview" });
  assert.deepEqual(parseRoute("#/a/123"), { kind: "activity", id: 123 });
});

test("#/settings", () => {
  assert.deepEqual(parseRoute("#/settings"), { kind: "settings" });
});

test("unknown hashes are home", () => {
  assert.deepEqual(parseRoute("#/a/abc"), { kind: "home" });
  assert.deepEqual(parseRoute("#/nope"), { kind: "home" });
});

test("closing goes back only when the activity was opened from home or the list", () => {
  const activity = { kind: "activity", id: 1 } as const;
  assert.equal(closeByBack("home", activity, false), true);
  assert.equal(closeByBack("list", activity, false), true);
  assert.equal(closeByBack(null, activity, false), false);
  assert.equal(closeByBack("overview", activity, false), false);
  assert.equal(closeByBack("activity", activity, true), true);
  assert.equal(closeByBack("activity", activity, false), false);
  assert.equal(closeByBack("activity", { kind: "home" }, true), false);
});

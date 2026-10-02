import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sleepBlocker,
  sleepDelay,
  type SleepConditions,
} from "../src/main/tabs/sleep-policy";
const idle: SleepConditions = {
  active: false,
  pinned: false,
  neverSleep: false,
  loading: false,
  playing: false,
  downloading: false,
  uploading: false,
  permission: false,
  sharing: false,
  devtools: false,
  fullscreen: false,
  recording: false,
  interaction: false,
};
test("automatic sleep respects every ongoing-work exclusion and pinned/never flags", () => {
  assert.equal(sleepBlocker(idle, true), undefined);
  for (const key of Object.keys(idle))
    assert.ok(sleepBlocker({ ...idle, [key]: true }, true), key);
  assert.equal(
    sleepBlocker({ ...idle, pinned: true, neverSleep: true }, false),
    undefined,
  );
  assert.ok(sleepBlocker({ ...idle, active: true }, false));
});
test("sleep settings use the selected deadline and disabled/never create no timer", () => {
  for (const minutes of [15, 30, 60])
    assert.equal(sleepDelay(true, minutes), minutes * 60000);
  assert.equal(sleepDelay(false, 30), undefined);
  assert.equal(sleepDelay(true, 0), undefined);
});

import assert from "node:assert/strict";
import test from "node:test";
import { message } from "./message.mjs";

const apple = { platform: "Apple", version: "3.0.0", build: "301782.19.1000" };
const android = { ...apple, platform: "Android", build: "4000001 / 4000002" };

test("only a confirmed release says shipped", () => {
  for (const input of [apple, android]) {
    const nightly = message({ ...input, event: "nightly-ready" });
    const candidate = message({ ...input, event: "candidate-ready" });
    const live = message({ ...input, event: "release-live", notes: "tester only" });
    assert.match(nightly.title, /^🌙 .* nightly ready$/);
    assert.match(nightly.status, /^Starfield/);
    assert.match(candidate.title, /^🧪 .* release candidate ready$/);
    assert.match(candidate.status, /^Charcoal/);
    assert.equal(nightly.text, candidate.text);
    assert.match(candidate.text, input === apple ? /TestFlight/ : /Google Play Internal/);
    assert.equal(live.title, `🚀 ${input.platform} 3.0.0 shipped`);
    assert.equal(live.status, `Charcoal · 3.0.0 (${input.build})`);
    assert.doesNotMatch(live.text, /tester only|Internal|TestFlight/);
  }
});

test("tester highlights fit on three lines without breaking Unicode", () => {
  const notes = `- First\r\n\n• Second\n${"🌙".repeat(170)}\nFourth`;
  const { text } = message({ ...android, event: "candidate-ready", notes });
  assert.ok(text.endsWith(`\n• First\n• Second\n• ${"🌙".repeat(159)}…`));
});

test("failure before reservation omits unknown metadata", () => {
  const alert = message({ event: "failure", platform: "Apple", stage: "eligibility" });
  assert.equal(alert.status, "Starfield");
  assert.equal(alert.text, "The eligibility check failed.");
});

test("unknown events and incomplete receipts cannot fall through to success", () => {
  for (const invalid of [
    { event: "submitted" },
    { event: "failure", stage: "unknown" },
    { platform: "Web" },
    { version: "" },
    { build: "" },
    { platform: "Android" },
  ])
    assert.throws(() => message({ ...apple, event: "release-live", ...invalid }));
});

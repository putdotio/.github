import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";

const action = parse(readFileSync(new URL("action.yml", import.meta.url), "utf8"));
const [prepare, send, confirm] = action.runs.steps;
const token = "xoxb-" + "offline";
const inputs = {
  "bot-token": token,
  "channel-id": "C" + "A".repeat(9),
  text: 'first & "second"\n$(exit 1) `${{ secrets.NAME }}` <!channel> <@USER>',
};
const ts = "1700000000.000001";

function step(t, step, values) {
  const dir = mkdtempSync(join(tmpdir(), "slack-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const output = join(dir, "output");
  writeFileSync(output, "");
  const env = {};
  for (const [key, expression] of Object.entries(step.env)) {
    env[key] = values[expression.split(".").at(-1).split(" ")[0]] ?? "";
  }
  const result = spawnSync(step.shell, ["-ec", step.run], {
    encoding: "utf8",
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      GITHUB_ACTION_PATH: import.meta.dirname,
      GITHUB_OUTPUT: output,
      GITHUB_REPOSITORY: "example/project",
      GITHUB_REF: "refs/heads/<!here>",
      GITHUB_SHA: "abcdef",
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_RUN_ID: "42",
      ...env,
    },
  });
  const data = readFileSync(output, "utf8");
  assert.ok(!(data + result.stdout + result.stderr).includes(token));
  return { status: result.status, data };
}

function payload(t, extra) {
  const result = step(t, prepare, { ...inputs, ...extra });
  assert.equal(result.status, 0);
  assert.match(result.data, /^payload=[^\n]+\n$/);
  return JSON.parse(result.data.slice("payload=".length));
}

test("multiline data stays literal and includes the exact run", (t) => {
  assert.deepEqual(payload(t), {
    channel: inputs["channel-id"],
    text: 'first &amp; "second"\n$(exit 1) `${{ secrets.NAME }}` &lt;!channel&gt; &lt;@USER&gt;\nexample/project refs/heads/&lt;!here&gt; abcdef\nhttps://github.com/example/project/actions/runs/42',
    mrkdwn: false,
    link_names: false,
    unfurl_links: false,
    unfurl_media: false,
  });
});

test("threaded blocks retain a plain fallback and visible context", (t) => {
  const block = { type: "section", text: { type: "plain_text", text: "<!here>" } };
  const message = payload(t, {
    title: "Check",
    status: "Failed",
    link: "https://example.org",
    "thread-ts": ts,
    blocks: JSON.stringify([block]),
  });
  assert.equal(message.thread_ts, ts);
  assert.equal(message.blocks[0].text.text, "&lt;!here&gt;");
  assert.match(
    message.blocks[1].text.text,
    /Check\nFailed\nhttps:\/\/example.org\nexample\/project/,
  );
  assert.match(message.text, /^Check\nFailed\nfirst .*second/);
});

test("invalid inputs never produce a request", (t) => {
  for (const bad of [
    { "bot-token": "" },
    { "channel-id": "" },
    { text: " " },
    { "channel-id": "#general" },
    { link: "javascript:alert(1)" },
    { "thread-ts": `${ts}\nok=true` },
    { blocks: "{" },
    { blocks: "{}" },
    { blocks: "[]" },
    { blocks: '[{"type":"divider","extra":true}]' },
    { blocks: '[{"type":"section","text":{"type":"mrkdwn","text":"<!here>"}}]' },
    { blocks: JSON.stringify(Array(50).fill({ type: "divider" })) },
  ]) {
    assert.deepEqual(step(t, prepare, { ...inputs, ...bad }), { status: 1, data: "" });
  }
});

test("only a confirmed send exposes a thread timestamp", (t) => {
  assert.equal(send.with.retries, "0");
  assert.equal(send.with["payload-templated"], "false");
  assert.deepEqual(step(t, confirm, { ok: "true", ts }), {
    status: 0,
    data: `delivered=true\nts=${ts}\n`,
  });
  for (const response of [
    { ok: "false", ts },
    {},
    { ok: "true" },
    { ok: "true", ts: `${ts}\nother=value` },
  ]) {
    assert.deepEqual(step(t, confirm, response), { status: 1, data: "" });
  }
});

const checkout = process.env.SLACK_ACTION_CHECKOUT;
test("pinned Slack transport sends once", { skip: !checkout }, (t) => {
  const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: checkout,
    encoding: "utf8",
  }).trim();
  assert.equal(send.uses, `slackapi/slack-github-action@${revision}`);
  const message = payload(t, {
    "thread-ts": ts,
    blocks: '[{"type":"section","text":{"type":"plain_text","text":"<!channel>"}}]',
  });
  const dir = mkdtempSync(join(tmpdir(), "transport-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const output = join(dir, "output");
  const bundle = join(checkout, "dist/index.js");
  const env = {};
  for (const [key, value] of Object.entries(send.with)) env[`INPUT_${key.toUpperCase()}`] = value;
  assert.equal(env.INPUT_TOKEN, "${{ inputs.bot-token }}");
  assert.equal(env.INPUT_PAYLOAD, "${{ steps.prepare.outputs.payload }}");
  for (const scenario of ["success", "rejected", "timeout", "limited"]) {
    writeFileSync(output, "");
    const result = spawnSync(
      process.execPath,
      [
        "--permission",
        `--allow-fs-read=${checkout}`,
        `--allow-fs-read=${dir}`,
        `--allow-fs-read=${import.meta.dirname}`,
        `--allow-fs-write=${dir}`,
        "--import",
        new URL("offline.mjs", import.meta.url).href,
        bundle,
      ],
      {
        timeout: 5000,
        encoding: "utf8",
        env: {
          ...env,
          INPUT_TOKEN: token,
          INPUT_PAYLOAD: JSON.stringify(message),
          GITHUB_OUTPUT: output,
          SCENARIO: scenario,
        },
      },
    );
    assert.equal(result.stdout.match(/^POST$/gm)?.length, 1, scenario);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(`fixture: ${scenario}`), result.stdout);
    const mask = result.stdout.indexOf(`::add-mask::${token}`);
    assert.ok(mask >= 0 && !result.stdout.slice(0, mask).includes(token));
    const data = readFileSync(output, "utf8");
    const ok = data.match(/^ok<<.*\n(true|false)\n/m)?.[1];
    assert.equal(ok, String(scenario === "success"));
    const timestamp = data.match(/^ts<<.*\n(.+)\n/m)?.[1];
    assert.equal(timestamp, scenario === "success" ? ts : undefined);
    assert.equal(step(t, confirm, { ok, ts: timestamp }).status, scenario === "success" ? 0 : 1);
  }
});

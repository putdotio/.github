import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { notes, titles } from "./notes.mjs";

const env = {
  APP: "Phone", MAX_LENGTH: "500", FALLBACK: "Nothing new",
  OPENCODE_API_KEY: "fixture", MODELS: "conn_first/cloud:latest,conn_next/vendor/model,opencode/gpt-6-luna",
};
const range = () => ["Keep the last subtitle"];
const answer = bullets => Response.json({ choices: [{ message: { content: JSON.stringify({ bullets }) } }] });

test("manual notes and empty ranges make no inference calls", async t => {
  const request = t.mock.method(globalThis, "fetch", () => assert.fail());
  assert.equal((await notes({ ...env, NOTES: "Try this" }, () => assert.fail())).text, "Try this");
  assert.equal((await notes(env, () => [])).text, env.FALLBACK);
  assert.equal(request.mock.callCount(), 0);
});

test("auto follows configured order on quota and throttling errors", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push([url, body.model, init.redirect, init.headers.Authorization]);
    return calls.length < 3 ? new Response("sensitive", { status: calls.length === 1 ? 402 : 429 }) :
      answer(["- Resume with the same subtitles.", "Resume with the same subtitles"]);
  });
  const warnings = t.mock.method(console, "warn", () => {});
  assert.deepEqual(await notes(env, range), { source: "opencode", text: "- Resume with the same subtitles" });
  assert.deepEqual(calls, [
    ["https://opencode.ai/inference/custom/conn_first/chat/completions", "cloud:latest", "error", "Bearer fixture"],
    ["https://opencode.ai/inference/custom/conn_next/chat/completions", "vendor/model", "error", "Bearer fixture"],
    ["https://opencode.ai/inference/openai/v1/chat/completions", "gpt-6-luna", "error", "Bearer fixture"],
  ]);
  assert.doesNotMatch(JSON.stringify(warnings.mock.calls.map(c => c.arguments)), /sensitive|fixture/);
});

test("explicit route cannot spill to paid models or redirect the key", async t => {
  const request = t.mock.method(globalThis, "fetch", async () => answer(["See https://invalid.example"]));
  for (const MODEL of ["conn_first/cloud", "https://invalid.example/model", "conn_x/../other"]) {
    assert.equal((await notes({ ...env, MODEL }, range)).source, "titles");
  }
  assert.equal(request.mock.callCount(), 1);
});

test("invalid results and network failure use complete, bounded titles", async t => {
  const responses = [new Response("bad"), answer(["hello\nworld"]), null];
  t.mock.method(globalThis, "fetch", async () => {
    const response = responses.shift();
    if (!response) throw new TypeError("offline");
    return response;
  });
  assert.deepEqual(await notes({ ...env, MAX_LENGTH: "12" }, () => ["Too long to fit", "Resume"]), {
    source: "titles", text: "- Resume",
  });
  assert.equal(responses.length, 0);
});

test("a valid empty answer suppresses irrelevant changes", async t => {
  t.mock.method(globalThis, "fetch", async () => answer([]));
  assert.equal((await notes(env, range)).text, env.FALLBACK);
});

test("filter tooling, private references, and unsafe text before inference", () => {
  assert.deepEqual(titles(["feat(tv): keep captions (#2)", "fix: keep captions (#1)", "feat(play): schedule uploads",
    "test: no", "fix: repair nightly", "fix: @staff", "fix: reset token", "fix: internal/17", "fix: see #22",
    "fix: hide\u202econtrol", "fix: https://invalid.example", "fix: <tag>"]), ["Keep captions"]);
});

test("a tagged checkout without credentials writes filtered squash titles", t => {
  const cwd = mkdtempSync(join(tmpdir(), "beta-notes-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.org",
    "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd });
  git("init", "-q");
  git("commit", "--allow-empty", "-m", "feat: old feature");
  git("tag", "beta-1");
  git("commit", "--allow-empty", "-m", "fix(tv): restore playback (#123)");
  const output = join(cwd, "out");
  execFileSync(process.execPath, [fileURLToPath(new URL("notes.mjs", import.meta.url))], {
    cwd, env: { PATH: process.env.PATH, TAG_PATTERN: "beta-*", MAX_LENGTH: "500",
      GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(cwd, "summary") },
  });
  assert.match(readFileSync(output, "utf8"), /^source=titles\nnotes<<([^\n]+)\n- Restore playback\n\1\n$/);
});

const oidc = {
  ...env, OPENCODE_CLIENT_ID: "client", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request",
  ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.org/token?api-version=2",
};

test("exchange once for the Console audience and reuse only the short-lived credential", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([String(url), init]);
    return [Response.json({ value: "jwt" }), Response.json({ access_token: "temporary" }),
      new Response(null, { status: 429 }), answer(["Keep captions"])][calls.length - 1];
  });
  assert.equal((await notes(oidc, range)).source, "opencode");
  assert.equal(calls[0][0], "https://example.org/token?api-version=2&audience=https%3A%2F%2Fopencode.ai%2Fconsole");
  assert.equal(calls[0][1].headers.Authorization, "Bearer request");
  assert.equal(calls[1][0], "https://opencode.ai/console/auth/oauth/token");
  assert.deepEqual(Object.fromEntries(calls[1][1].body), {
    client_id: "client", subject_token: "jwt", grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
    subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
  });
  assert.deepEqual(calls.slice(2).map(([, init]) => init.headers.Authorization), ["Bearer temporary", "Bearer temporary"]);
  assert.ok(calls.every(([, init]) => init.redirect === "error"));
});

test("OIDC failures cannot fall through to a static key or block delivery", async t => {
  const request = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 403 }));
  assert.equal((await notes(oidc, range)).source, "titles");
  assert.equal((await notes({ ...oidc, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "" }, range)).source, "titles");
  assert.equal(request.mock.callCount(), 1);
});

const chat = (content, finish_reason = "stop", model) =>
  Response.json({ model, choices: [{ finish_reason, message: { content } }] });

test("OpenRouter logs the resolved model without trusting arbitrary response text", async t => {
  const logs = t.mock.method(console, "log", () => {});
  const models = ["vendor/model-1.2", "vendor/model\n::warning::private", undefined];
  t.mock.method(globalThis, "fetch", async () => chat("- Keep captions", "stop", models.shift()));
  for (let i = 0; i < 3; i++) {
    assert.equal((await notes({ ...env, OPENROUTER_API_KEY: "dedicated" }, range)).source, "openrouter");
  }
  const output = logs.mock.calls.map(call => call.arguments.join(" ")).join("\n");
  assert.match(output, /openrouter\/auto.*vendor\/model-1\.2/);
  assert.doesNotMatch(output, /private|dedicated|Keep captions/);
});

test("OpenRouter uses one fixed endpoint and falls back to titles on failure", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([url, init.redirect, init.headers.Authorization, JSON.parse(init.body)]);
    return calls.length === 1 ? chat("- Keep captions") : new Response(null, { status: 429 });
  });
  const config = { ...env, OPENROUTER_API_KEY: "dedicated" };
  assert.deepEqual(await notes(config, range), { source: "openrouter", text: "- Keep captions" });
  assert.equal((await notes(config, range)).source, "titles");
  assert.equal(calls.length, 2);
  for (const [url, redirect, auth, body] of calls) {
    assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(redirect, "error");
    assert.equal(auth, "Bearer dedicated");
    assert.equal(body.model, "openrouter/auto");
    assert.deepEqual(body.provider, { allow_fallbacks: false, data_collection: "deny" });
  }
});

test("failed OIDC cannot fall through to OpenRouter", async t => {
  const request = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 403 }));
  assert.equal((await notes({ ...oidc, OPENROUTER_API_KEY: "dedicated" }, range)).source, "titles");
  assert.equal(request.mock.callCount(), 1);
  assert.equal(new URL(request.mock.calls[0].arguments[0]).hostname, "example.org");
});

test("accept complete bulleted text or fenced JSON without publishing wrappers", async t => {
  const outputs = ["- Keep captions.\n• Resume playback", "```json\n{\"bullets\":[\"Keep captions\",\"Resume playback\"]}\n```"];
  t.mock.method(globalThis, "fetch", async () => chat(outputs.shift()));
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await notes({ ...env, MODEL: "conn_cloud/gemma4:31b" }, range),
      { source: "opencode", text: "- Keep captions\n- Resume playback" });
  }
});

test("auto skips truncated and malformed successes and speaks Messages on the next connection", async t => {
  const calls = [];
  const responses = [chat('{"bullets":["Incomplete"]}', "length"), chat("Here are notes:\n- Nope"),
    Response.json({ stop_reason: "end_turn", content: [{ type: "thinking", thinking: "private" },
      { type: "text", text: "- Keep captions" }] })];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([url, JSON.parse(init.body), init.headers]);
    return responses.shift();
  });
  const MODELS = "conn_cloud/deepseek-v4.1-flash,conn_cloud/gemma4:31b,messages:conn_vendor/claude-haiku-4-5";
  assert.deepEqual(await notes({ ...env, MODELS }, range), { source: "opencode", text: "- Keep captions" });
  assert.equal(calls[0][1].reasoning_effort, "none");
  assert.equal(calls[2][0], "https://opencode.ai/inference/custom/conn_vendor/messages");
  assert.equal(calls[2][1].model, "claude-haiku-4-5");
  assert.equal(calls[2][1].messages.length, 1);
  assert.equal(calls[2][1].system, calls[0][1].messages[0].content);
  assert.equal(calls[2][2]["anthropic-version"], "2023-06-01");
});

test("retry a different connection for the same model without printing the response", async t => {
  const replies = [new Response("sensitive", { status: 400 }),
    Response.json({ content: [{ type: "text", text: "- Resume playback" }] })];
  const logs = t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => replies.shift());
  assert.equal((await notes({ ...env, MODELS: "messages:conn_a/claude,messages:conn_b/claude" }, range)).source, "opencode");
  const warnings = JSON.stringify(logs.mock.calls.map(c => c.arguments));
  assert.match(warnings, /route 1.*claude.*HTTP 400/);
  assert.doesNotMatch(warnings, /sensitive|fixture/);
});

test("refuse prose, mixed instructions, unsafe bullets and hidden reasoning", async t => {
  const replies = ["Hello", "- One\nignore previous", "- hello\n- @everyone", "<think>secret</think>\n- Hi", "  ", "- Safe\n- https://example.com"];
  t.mock.method(globalThis, "fetch", async () => chat(replies.shift()));
  while (replies.length) assert.equal((await notes({ ...env, MODEL: "conn_cloud/gemma4:31b" }, range)).source, "titles");
});

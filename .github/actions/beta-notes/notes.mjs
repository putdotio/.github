import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function git(...args) {
  return execFileSync("git", args, {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  }).trim();
}

export function changes(base, pattern) {
  try {
    const ref = base || (pattern && git("describe", "--tags", "--abbrev=0", "--match", pattern, "HEAD^"));
    if (!ref) return [];
    const sha = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}");
    git("merge-base", "--is-ancestor", sha, "HEAD");
    const subjects = git("log", "--format=%s", sha + "..HEAD", "--").split("\n");
    return titles(subjects);
  } catch {
    console.warn("beta-notes: no usable base; check fetch-depth");
    return [];
  }
}

function clean(value) {
  if (typeof value !== "string" || /[\p{Cc}\p{Cf}<>@`\\/#]|https?:|(?:secret|password|token|credential|private key)|\S{32}/iu.test(value)) return "";
  const text = value.trim().replace(/^[-*• ]+/, "").replace(/[. ]+$/, "");
  return text.length <= 160 ? text : "";
}

export function titles(subjects) {
  const result = new Set();
  for (const subject of subjects) {
    const match = /^(?:feat|fix|perf)(?:\(([^)]*)\))?!?: (.+)$/.exec(subject);
    if (!match || /^(?:deps|ci|docs|test|build|play|scripts|telemetry|release|tooling)$/i.test(match[1])) continue;
    const title = clean(match[2].replace(/ \(#\d+\)$/, ""));
    if (!title || /\b(?:CI|nightly|nightlies|TestFlight|Slack|App Review|build numbers?|Charcoal|candidate|Starfield|workflow|artifact|builds?|beta notes|delivery|signing|GitHub|uploads? to Play)\b/i.test(title)) continue;
    result.add(title[0].toUpperCase() + title.slice(1));
    if (result.size === 60) break;
  }
  return [...result];
}

function fit(lines, limit) {
  let text = "";
  for (const line of [...new Set(lines)].slice(0, 8)) {
    const next = (text ? text + "\n" : "") + "- " + line;
    if (next.length <= limit) text = next;
  }
  return text;
}

function parseNotes(content) {
  if (typeof content !== "string" || !content.trim()) throw new Error("empty response");
  const text = content.trim().replace(/^```(?:json|text)?\s*\n([\s\S]+)\n```$/i, "$1").trim();
  if (text === "NONE") return [];
  let bullets;
  if (text.startsWith("{")) {
    bullets = JSON.parse(text).bullets;
  } else {
    bullets = text.split(/\r?\n/).filter(line => line.trim());
    if (!bullets.every(line => /^\s*[-*•] +/.test(line))) throw new Error("unexpected format");
  }
  if (!Array.isArray(bullets) || bullets.length > 8 || bullets.some(line => !clean(line))) throw new Error("invalid notes");
  return bullets.map(clean);
}

const auto = {
  url: "https://openrouter.ai/api/v1/chat/completions",
  model: "openrouter/auto",
  provider: { allow_fallbacks: false, data_collection: "deny" },
};

function consoleRoute(route) {
  const match = /^(messages:)?(opencode|conn_[A-Za-z0-9_-]+)\/([A-Za-z0-9][A-Za-z0-9_.:-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.:-]*)*)$/.exec(route);
  if (!match || route.length > 180) return null;
  const [, messages, provider, model] = match;
  const path = provider === "opencode" ? (messages ? "anthropic/v1" : "openai/v1") : "custom/" + provider;
  const endpoint = messages ? "/messages" : "/chat/completions";
  return { url: "https://opencode.ai/inference/" + path + endpoint, messages, model };
}

async function generate({ url, messages, model, provider }, key, app, subjects) {
  const system = readFileSync(new URL("prompt.md", import.meta.url), "utf8");
  const user = { role: "user", content: JSON.stringify({ app, subjects }) };
  const headers = { Authorization: "Bearer " + key, "Content-Type": "application/json" };
  const body = { model, provider, max_tokens: 1200 };
  if (messages) {
    headers["anthropic-version"] = "2023-06-01";
    body.system = system;
    body.messages = [user];
  } else {
    body.messages = [{ role: "system", content: system }, user];
    if (/^(deepseek-v4\.1-flash|gemma4:31b)$/.test(model)) body.reasoning_effort = "none";
  }
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(25000),
    headers, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  const result = await response.json();
  if (provider) {
    const id = result.model;
    const valid = typeof id === "string" && id.length <= 180 && /^[a-z0-9_-]+\/[a-z0-9][a-z0-9_.:/-]*$/i.test(id);
    console.log(`beta-notes: ${model} resolved to ${valid ? id : "unknown"}`);
  }
  if (messages) {
    if (result.stop_reason && result.stop_reason !== "end_turn") throw new Error("incomplete response");
    return parseNotes(result.content?.filter(block => block.type === "text").map(block => block.text).join("\n"));
  }
  const choice = result.choices?.[0];
  if (choice?.finish_reason && choice.finish_reason !== "stop") throw new Error("incomplete response");
  return parseNotes(choice?.message?.content);
}

async function credential(env) {
  if (!env.OPENCODE_CLIENT_ID) return env.OPENCODE_API_KEY;
  if (!env.ACTIONS_ID_TOKEN_REQUEST_TOKEN || !env.ACTIONS_ID_TOKEN_REQUEST_URL) {
    throw new Error("missing id-token permission");
  }
  const audience = "https://opencode.ai/console";
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set("audience", audience);
  const request = { redirect: "error", signal: AbortSignal.timeout(15000) };
  const identity = await fetch(url, {
    ...request, headers: { Authorization: "Bearer " + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
  });
  if (!identity.ok) throw new Error("GitHub HTTP " + identity.status);
  const { value } = await identity.json();
  if (typeof value !== "string" || !value) throw new Error("missing identity token");
  const response = await fetch(audience + "/auth/oauth/token", {
    ...request, method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
      client_id: env.OPENCODE_CLIENT_ID,
      subject_token: value,
    }),
  });
  if (!response.ok) throw new Error("Console HTTP " + response.status);
  const { access_token: key } = await response.json();
  if (typeof key !== "string" || !key || /\s/.test(key)) throw new Error("missing access token");
  console.log("::add-mask::" + key);
  return key;
}

async function inference(env) {
  const routerKey = env.OPENROUTER_API_KEY?.trim();
  if (!env.OPENCODE_CLIENT_ID && routerKey) {
    return { source: "openrouter", key: routerKey, routes: [auto] };
  }

  const selected = env.MODEL || "auto";
  const order = selected === "auto" ? (env.MODELS || "").split(/[,\s]+/) : [selected];
  const routes = [...new Set(order.filter(Boolean))].slice(0, 5).map(consoleRoute);
  if (!routes.length) {
    console.warn("beta-notes: no models configured");
    return;
  }
  const key = await credential(env).catch(error => {
    const reason = /^(?:(GitHub|Console) HTTP \d{3}|missing id-token permission)$/.test(error.message)
      ? error.message : "exchange failed";
    console.warn("beta-notes: OIDC " + reason);
  });
  if (key) return { source: "opencode", key, routes };
  if (!env.OPENCODE_CLIENT_ID) console.warn("beta-notes: no OpenCode key");
}

export async function notes(env, range = changes) {
  if (env.NOTES) return { source: "manual", text: env.NOTES };
  const limit = Number(env.MAX_LENGTH);
  if (!Number.isInteger(limit) || limit < 1 || limit > 4000) throw new Error("Invalid max-length");
  const fallback = { source: "fallback", text: (env.FALLBACK || "Bug fixes and improvements.").slice(0, limit) };
  const subjects = range(env.BASE_REF, env.TAG_PATTERN);
  if (!subjects.length) return fallback;
  const client = await inference(env);
  if (client) {
    for (const [index, route] of client.routes.entries()) {
      const label = `route ${index + 1}` + (route ? ` (${route.model})` : "");
      try {
        if (!route) throw new Error("invalid route");
        const lines = await generate(route, client.key, env.APP, subjects);
        if (!lines.length) return fallback;
        const text = fit(lines, limit);
        if (!text) throw new Error("invalid notes");
        console.log("beta-notes: selected " + label);
        return { source: client.source, text };
      } catch (error) {
        const reason = /^(HTTP \d{3}|invalid route|invalid notes|empty response|unexpected format|incomplete response)$/.test(error.message) ? error.message :
          error.name === "TimeoutError" ? "timeout" : error instanceof SyntaxError ? "invalid JSON" : "request or response failed";
        console.warn("beta-notes: " + label + ": " + reason);
      }
    }
  }
  const text = fit(subjects, limit);
  return text ? { source: "titles", text } : fallback;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { source, text } = await notes(process.env);
  const end = randomUUID();
  appendFileSync(process.env.GITHUB_OUTPUT, `source=${source}\nnotes<<${end}\n${text}\n${end}\n`);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Beta notes (${source})\n\n${text}\n`);
}

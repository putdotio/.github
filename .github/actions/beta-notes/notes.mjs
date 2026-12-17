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

async function generate(route, key, app, subjects) {
  const match = /^(opencode|conn_[A-Za-z0-9_-]+)\/([A-Za-z0-9][A-Za-z0-9_.:-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.:-]*)*)$/.exec(route);
  if (!match || route.length > 180) throw new Error("invalid route");
  const [, provider, model] = match;
  const path = provider === "opencode" ? "openai/v1" : "custom/" + provider;
  const response = await fetch("https://opencode.ai/inference/" + path + "/chat/completions", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(25000),
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({
      model, max_tokens: 1200,
      messages: [
        { role: "system", content: readFileSync(new URL("prompt.md", import.meta.url), "utf8") },
        { role: "user", content: JSON.stringify({ app, subjects }) },
      ],
    }),
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  const result = await response.json();
  const { bullets } = JSON.parse(result.choices[0].message.content);
  if (!Array.isArray(bullets) || bullets.length > 8 || bullets.some(line => !clean(line))) throw new Error("invalid notes");
  return bullets.map(clean);
}

export async function notes(env, range = changes) {
  if (env.NOTES) return { source: "manual", text: env.NOTES };
  const limit = Number(env.MAX_LENGTH);
  if (!Number.isInteger(limit) || limit < 1 || limit > 4000) throw new Error("Invalid max-length");
  const fallback = { source: "fallback", text: (env.FALLBACK || "Bug fixes and improvements.").slice(0, limit) };
  const subjects = range(env.BASE_REF, env.TAG_PATTERN);
  if (!subjects.length) return fallback;
  const selected = env.MODEL || "auto";
  const order = selected === "auto" ? (env.MODELS || "").split(/[,\s]+/) : [selected];
  const routes = [...new Set(order.filter(Boolean))].slice(0, 5);
  if (!routes.length) console.warn("beta-notes: no models configured");
  else if (env.OPENCODE_API_KEY) {
    for (const [index, route] of routes.entries()) {
      try {
        const lines = await generate(route, env.OPENCODE_API_KEY, env.APP, subjects);
        if (!lines.length) return fallback;
        const text = fit(lines, limit);
        if (!text) throw new Error("invalid notes");
        console.log("beta-notes: selected route " + (index + 1) + " (" + route.split("/").slice(1).join("/") + ")");
        return { source: "opencode", text };
      } catch (error) {
        const reason = /^(HTTP \d{3}|invalid route|invalid notes)$/.test(error.message) ? error.message :
          error.name === "TimeoutError" ? "timeout" : "request or response failed";
        console.warn("beta-notes: route " + (index + 1) + ": " + reason);
      }
    }
  } else console.warn("beta-notes: no OpenCode key");
  const text = fit(subjects, limit);
  return text ? { source: "titles", text } : fallback;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { source, text } = await notes(process.env);
  const end = randomUUID();
  appendFileSync(process.env.GITHUB_OUTPUT, `source=${source}\nnotes<<${end}\n${text}\n${end}\n`);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Beta notes (${source})\n\n${text}\n`);
}

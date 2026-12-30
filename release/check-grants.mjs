import { readFile } from "node:fs/promises";
import { join } from "node:path";
import authority from "./authority.json" with { type: "json" };

async function readCaller(repo, root) {
  if (!/^putdotio\/[a-z0-9][a-z0-9_.-]*$/i.test(repo)) throw new Error("Invalid caller repository");
  if (root) return JSON.parse(await readFile(join(root, repo.split("/")[1], "wax.json"), "utf8"));

  const response = await fetch(`https://raw.githubusercontent.com/${repo}/HEAD/wax.json`, {
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function checkGrant(grant, caller) {
  const { repo, track, workflow } = grant;
  if (caller === null) return "wax.json unavailable";
  const matches = caller.tracks.filter((entry) => entry.name === track);
  if (!matches.length) return "track unavailable";
  if (matches.length !== 1 || !Array.isArray(matches[0].assets)) {
    throw new Error("Expected one matching track with an assets array");
  }
  const count = matches[0].assets.length;
  const operation = count ? "publish" : "empty";
  const signer = count ? `${repo}/.github/workflows/${workflow}` : "";
  if (grant.operation !== operation || grant.signer !== signer) {
    throw new Error(`assets.length=${count}: expected ${operation} with signer "${signer}"`);
  }
}

export async function checkGrants(grants, load) {
  const failures = [];
  for (const grant of grants) {
    if (!["empty", "publish"].includes(grant.operation)) continue;
    const label = `${grant.repo}:${grant.track}`;
    try {
      const skipped = checkGrant(grant, await load(grant.repo));
      if (skipped) warn(`${label}: skipped (${skipped})`);
      else console.log(`${label}: ${grant.operation} OK`);
    } catch (error) {
      failures.push(`${label}: ${error.message}`);
    }
  }
  return failures;
}

function warn(message) {
  const prefix = process.env.GITHUB_ACTIONS ? "::warning file=release/authority.json::" : "";
  console.warn(prefix + message.replaceAll(/[\r\n]/g, " "));
}

if (import.meta.main) {
  const failures = await checkGrants(authority.grants, (repo) => readCaller(repo, process.argv[2]));
  failures.forEach(warn);
  if (failures.length) process.exitCode = 1;
}

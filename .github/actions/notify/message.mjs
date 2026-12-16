import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const stores = {
  Apple: ["TestFlight for iOS and tvOS", "the App Store", "check both TestFlight receipts"],
  Android: ["Google Play Internal for mobile and TV", "Google Play", "reconcile both Play bundles"],
};

function changelog(notes) {
  const lines = notes
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^[-*•]\s+/, ""))
    .filter(Boolean);
  return lines
    .slice(0, 3)
    .map((line) => {
      const chars = Array.from(line);
      return `\n• ${chars.length > 160 ? chars.slice(0, 159).join("").trimEnd() + "…" : line}`;
    })
    .join("");
}

export function message({ event, platform, version, build, stage, notes = "" }) {
  if (!Object.hasOwn(stores, platform)) throw new Error("Unknown native platform");
  const [internal, production, recovery] = stores[platform];
  if (version && !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid version");
  if (event === "failure") {
    const reasons = {
      eligibility: "The eligibility check failed.",
      notes: "Could not generate tester notes.",
      distribution: `Distribution failed; ${recovery} before retrying.`,
    };
    if (!Object.hasOwn(reasons, stage)) throw new Error("Unknown failure stage");
    return {
      title: `🔴 ${platform} nightly failed`,
      text: reasons[stage],
      status: ["Starfield", version].filter(Boolean).join(" · "),
    };
  }
  const validBuild =
    platform === "Apple" ? /^\d{1,6}(?:\.\d{1,6}){0,2}$/ : /^\d{1,10} \/ \d{1,10}$/;
  if (!version || !validBuild.test(build)) throw new Error("Missing or invalid build identity");
  if (platform === "Android") {
    const [mobile, tv] = build.split(" / ").map(Number);
    if (mobile < 1 || tv !== mobile + 1) throw new Error("Invalid mobile and TV pair");
  }
  const identity = `${version} (${build})`;
  if (event === "release-live") {
    return {
      title: `🚀 ${platform} ${version} shipped`,
      text: `Now available on ${production}.`,
      status: `Charcoal · ${identity}`,
    };
  }
  if (event !== "nightly-ready" && event !== "candidate-ready") throw new Error("Unknown event");
  const nightly = event === "nightly-ready";
  return {
    title: nightly ? `🌙 ${platform} nightly ready` : `🧪 ${platform} release candidate ready`,
    text: `Available on ${internal}.${changelog(notes)}`,
    status: `${nightly ? "Starfield" : "Charcoal"} · ${identity}`,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { EVENT, PLATFORM, VERSION, BUILD, STAGE, NOTES, GITHUB_OUTPUT } = process.env;
  const result = message({
    event: EVENT,
    platform: PLATFORM,
    version: VERSION,
    build: BUILD,
    stage: STAGE,
    notes: NOTES,
  });
  appendFileSync(GITHUB_OUTPUT, `message=${JSON.stringify(result)}\n`);
}

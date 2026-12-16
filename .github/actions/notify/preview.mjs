import { message } from "./message.mjs";

for (const platform of ["Apple", "Android"]) {
  for (const event of ["nightly-ready", "candidate-ready", "release-live", "failure"]) {
    const { title, text, status } = message({
      platform,
      event,
      version: "3.0.0",
      build: platform === "Apple" ? "482" : "4000001 / 4000002",
      notes: "- Resume playback on TV\n- Fix folder selection",
      stage: "distribution",
    });
    console.log(`${title}\n${text}\n${status} · 0123456 · View workflow\n`);
  }
}

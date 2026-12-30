import assert from "node:assert/strict";
import test from "node:test";
import { checkGrants } from "./check-grants.mjs";

const swift = {
  repo: "putdotio/putio-sdk-swift",
  track: "stable",
  workflow: "ci.yml",
  operation: "empty",
  signer: "",
};
const callerSigner = "putdotio/putio-sdk-swift/.github/workflows/ci.yml";
const manifests = {
  "putdotio/putio-sdk-swift": [],
  "putdotio/putio-sdk-kotlin": ["putio-sdk-kotlin-{version}.zip"],
  "putdotio/putio-roku": ["putio-roku-v{version}.zip"],
  "putdotio/putio-cli": [
    "putio-cli-{version}-darwin-arm64.tar.gz",
    "putio-cli-{version}-windows-amd64.zip",
  ],
};
const load = (repo) => ({ tracks: [{ name: "stable", assets: manifests[repo] }] });

test("rejects the former Swift publish grant and checks each field independently", async () => {
  for (const change of [
    { operation: "publish", signer: callerSigner },
    { operation: "publish" },
    { signer: callerSigner },
  ]) {
    const failures = await checkGrants([{ ...swift, ...change }], load);
    assert.match(failures[0], /putio-sdk-swift:stable.*expected empty with signer ""/);
  }
});

test("accepts Swift, Kotlin, Roku and CLI, ignoring separate npm and formula grants", async () => {
  const publish = (repo, workflow) => ({
    repo,
    track: "stable",
    workflow,
    operation: "publish",
    signer: `${repo}/.github/workflows/${workflow}`,
  });
  const cli = publish("putdotio/putio-cli", "ci.yml");
  const grants = [
    swift,
    publish("putdotio/putio-sdk-kotlin", "ci.yml"),
    publish("putdotio/putio-roku", "release.yml"),
    cli,
    { ...cli, operation: "npm", signer: "uinaf/.github/.github/workflows/publish-npm.yml" },
    { ...cli, operation: "formula" },
  ];
  assert.deepEqual(await checkGrants(grants, load), []);
});

test("uses the named track and requires its caller signer for assets", async () => {
  const failures = await checkGrants([{ ...swift, operation: "publish" }], () => ({
    tracks: [
      { name: "preview", assets: [] },
      { name: "stable", assets: ["archive.zip"] },
    ],
  }));
  assert.ok(failures[0].includes(callerSigner));
});

test("allows onboarding before the caller or track exists", async () => {
  assert.deepEqual(await checkGrants([swift], () => null), []);
  assert.deepEqual(await checkGrants([swift], () => ({ tracks: [] })), []);
});

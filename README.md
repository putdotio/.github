<div align="center">
  <p>
    <img src="assets/icon.png" width="72" alt="put.io Boncuk logo">
  </p>

  <h1>putdotio/.github</h1>
</div>

Reusable GitHub Actions workflows and composite actions for put.io
repositories. A workflow or action applies to a repository only once it
commits a caller. Reusable workflows must live in `.github/workflows/`, so each
team's workflows carry its name as a prefix; the actions in `.github/actions/`
are team-neutral.

The one community-health fallback is [`SECURITY.md`](SECURITY.md): GitHub
shows it for every put.io repository, public or private, that has no
`SECURITY.md` of its own.

On pushes to `main`, [Wax](wax.json) plans a release from Conventional Commits
since the last immutable release. [The release workflow](.github/workflows/release.yml)
runs [Verify](.github/workflows/verify.yml) on that commit. If Verify passes, it
uses the repository token to publish the tag and notes. The shared workflow
holds the grant because this repository cannot authorize itself.
Callers pin the release commit and include the tag in a version comment.
Renovate moves the pin. Removing an input, adding a required input, renaming
an output, or changing a default that alters caller behavior ships as a major.

## Checking Wax release grants

Run `node release/check-grants.mjs ..` to compare [release grants](release/authority.json)
with `wax.json` in sibling checkouts. Omit `..` to read public default branches,
as Verify does on pull requests. That comparison is advisory: a grant can land
before its caller. A public 404 or missing track produces a skip warning.

Tracks without assets use `empty` and a blank signer. Tracks with assets use
`publish` and the caller workflow as signer. The check ignores npm and formula
grants. Run `node --test release/check-grants.test.mjs` for offline examples.

## Renovate

[`renovate-config.json`](renovate-config.json) is the shared dependency-update
policy. The Renovate app runs only where a repository commits a config:

```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": ["github>putdotio/.github:renovate-config"]
}
```

Vite+ repositories with explicit Vitest or `@vitest/*` pins extend
`github>putdotio/.github:renovate-vite-plus` instead
([`renovate-vite-plus.json`](renovate-vite-plus.json)). Standalone Vitest keeps
the base preset.

## Publishing npm packages

Each package calls the [Wax publisher](https://github.com/uinaf/.github/blob/v6.3.1/.github/workflows/publish-npm.yml)
directly from `ci.yml` after its verification jobs pass. The
[put.io grants](release/npm-authority.json) authorize each repository and
package. Keep the caller's `ci.yml` and `release` environment registered with
npm for trusted publishing.

Wax uses Git tags and Conventional Commits to choose the version. Keep
`0.0.0` in `package.json` and define the release track in `wax.json`.
The publisher stamps the version during packaging, writes tags and releases
with `GITHUB_TOKEN`, and publishes to npm with OIDC.

```yaml
release:
  if: github.event_name == 'push' && github.ref == 'refs/heads/main' && !contains(github.event.head_commit.message, '[skip ci]')
  needs: [verify]
  permissions:
    contents: write
    id-token: write
  uses: uinaf/.github/.github/workflows/publish-npm.yml@a1933ca6522773e0e8c030c00a10f2324b91e792 # v7.1.0
```

## actions/scan

[`actions/scan`](.github/actions/scan/action.yml) runs the
[uinaf scan action](https://github.com/uinaf/.github/tree/main/.github/actions/scan),
which owns the scanners and their versions. It scans secrets and workflows as
the last steps of the caller's existing `verify` job, after its checkout:

```yaml
concurrency:
  group: ${{ github.workflow }}-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

jobs:
  verify:
    steps:
      # checkout and the existing steps
      - if: ${{ !cancelled() }}
        uses: putdotio/.github/.github/actions/scan@<commit> # vX.Y.Z
```

It also fails when CI does another of our repositories' work. A real exception
is one line with a reason in
[`.github/cross-repo.txt`](https://github.com/uinaf/.github#cross-repository-work).

It scans a pull request against its base, a push over its pushed range, and a
`workflow_dispatch` over full history, so the caller's `verify` workflow needs
all three triggers. A read-only `GITHUB_TOKEN` is enough, which covers pull
requests from forks. Keep the per-run concurrency group: a shared push group
cancels a queued push run and leaves its range unscanned.

That group does not serialize release, publish, or deploy jobs in the same
workflow. The [npm publisher](#publishing-npm-packages) serializes its own
runs. For other jobs, use a job-level `release-${{ github.repository }}-main`
group with `cancel-in-progress: false` and `queue: max`, and check out `github.sha`. Without
`queue: max`, a late older release replaces a newer pending one, then skips
because `main` moved on.

- A repository on non-GitHub runner labels lists them in
  `.github/arbitre.yaml`.
- Dispatch once after a scanner upgrade; a dispatch scans full history.

## actions/links

[`actions/links`](.github/actions/links/action.yml) checks relative links and
heading anchors in tracked Markdown with lychee, as a step of the caller's
existing `verify` job on every event:

```yaml
- uses: putdotio/.github/.github/actions/links@<commit> # vX.Y.Z
```

It runs offline, so web links are not checked. Mark vendored paths
`linguist-vendored` in `.gitattributes`; a root `.lycheeignore` or
`lychee.toml` adds exceptions.

## actions/beta-notes

[`actions/beta-notes`](.github/actions/beta-notes/action.yml) accepts hand-written
`notes` or summarizes filtered feature, fix and performance titles since `base`
or the last matching tag. Use Node 22 or later on a trusted branch.

For OpenRouter, use a `beta-notes` environment restricted to `main`. Store a
dedicated inference key from a BYOK-only workspace as `OPENROUTER_API_KEY`.
Pass `openrouter-api-key: ${{ secrets.OPENROUTER_API_KEY }}` and omit the
Console inputs and `id-token` permission. The action sends one request to
`openrouter/auto`. OpenRouter can try other eligible endpoints within that
request. Enable **BYOK-only routing** in the workspace to exclude shared
capacity. A failed request leaves the action to use filtered titles or `fallback`.

For Console OIDC, use the following configuration. An OIDC client ID takes
precedence over static keys, including when the exchange fails.

```yaml
permissions:
  contents: read
  id-token: write
steps:
  - uses: actions/checkout@<commit>
    with:
      fetch-depth: 0
      persist-credentials: false
  - id: notes
    uses: putdotio/.github/.github/actions/beta-notes@<commit> # vX.Y.Z
    with:
      app: put.io for Apple TV
      tag-pattern: apple-tv-v*
      opencode-client-id: ${{ vars.OPENCODE_CLIENT_ID }}
      models: ${{ vars.BETA_NOTES_MODELS }}
```

Use a models-only [OpenCode service account](https://opencode.ai/docs/console/api/#service-accounts).
Restrict GitHub OIDC to the repository IDs, branch, workflow paths and events
that generate notes. Set `OPENCODE_CLIENT_ID` to the Console key ID. The action
exchanges a GitHub token for an hour of access. If you supply a client ID,
the action ignores `opencode-api-key` even when the exchange fails.
Keep vendor keys in [Console connections](https://opencode.ai/docs/console/api/providers/).
List routes in preference order, for example
`conn_first/cloud-model,messages:conn_second/claude-haiku-4-5,opencode/gpt-6-luna`.
Prefix Anthropic Messages routes with `messages:`. Other routes use Chat
Completions. Each connection has its own ID, so you can list the same model
on multiple connections. The action tries the next route on network errors,
HTTP errors, incomplete responses or unusable notes.
Replace each connection and model with its Console ID. Include a paid Console
route only if you authorize that spend.

`model: auto` tries up to five distinct routes, once each. Set `model` to one
route to disable failover. Only the app name and filtered titles accompany the
prompt. With no key, no routes or failed requests, the action uses the titles.
An empty selection or missing base gives `fallback`. Set `max-length: 500`
for Google Play. Hand-written notes pass through unchanged.

## actions/notify

Use [notify](.github/actions/notify/action.yml) for Apple and Android delivery.
The caller verifies both artifacts, chooses the destination and passes the
receipt. Run it only on a new confirmation, never on a dry run or a skip.

```yaml
- uses: putdotio/.github/.github/actions/notify@<commit> # vX.Y.Z
  with:
    event: nightly-ready
    platform: Apple
    version: ${{ needs.delivery.outputs.version }}
    build: ${{ needs.delivery.outputs.build }}
    commit: ${{ needs.delivery.outputs.sha }}
    notes: ${{ needs.delivery.outputs.notes }}
    bot-token: ${{ secrets.SLACK_BOT_TOKEN }}
    channel-id: ${{ vars.SLACK_CHANNEL_ID }}
```

Use `nightly-ready` or `candidate-ready` for tester access. Only pass
public-safe notes. The message includes up to three short highlights.
Use `release-live` after the store confirms public release of both artifacts,
never on submission. Use the artifact SHA even if main moved.
Pass Android codes as `4000001 / 4000002` (mobile first).
For a nightly `failure`, supply `stage` (`eligibility`, `notes` or
`distribution`) and omit unknown build details. Inspect Slack before retrying
a notification. Never repeat a store operation to repair a message.

Preview all eight messages offline with `node .github/actions/notify/preview.mjs`.
The [Slack transport](#actionsslack) owns links, escaping and delivery confirmation.

## actions/slack

[`actions/slack`](.github/actions/slack/action.yml) posts once with a bot that
has `chat:write` and belongs to the destination channel. Use a trusted job on
a protected ref with Bash and Node 24 or newer. Pass the bot token as a GitHub
secret and the channel ID as a variable. Keep both out of message content.
No checkout or GitHub token permissions are needed.

Notify only on failure and keep the original job result:

```yaml
notify:
  needs: verify
  if: failure() && github.event_name == 'push' && github.ref == 'refs/heads/main'
  runs-on: ubuntu-latest
  permissions: {}
  timeout-minutes: 2
  steps:
    - id: notice
      continue-on-error: true
      uses: putdotio/.github/.github/actions/slack@<commit> # vX.Y.Z
      with:
        bot-token: ${{ secrets.SLACK_BOT_TOKEN }}
        channel-id: ${{ vars.SLACK_CHANNEL_ID }}
        title: 🔴 Verification failed
        status: Linux · Node 24
        text: Check the failed job in this run.
    - if: steps.notice.outcome == 'failure'
      run: echo '::warning::Check Slack before sending another notification.'
```

To reply in the same job, use the parent message's `ts`:

```yaml
- if: steps.notice.outputs.delivered == 'true'
  uses: putdotio/.github/.github/actions/slack@<commit> # vX.Y.Z
  with:
    bot-token: ${{ secrets.SLACK_BOT_TOKEN }}
    channel-id: ${{ vars.SLACK_CHANNEL_ID }}
    thread-ts: ${{ steps.notice.outputs.ts }}
    text: Investigation started.
```

Use `title` for the bold outcome, `text` for one sentence explaining the failure
and `status` for known build details. The context line links the seven-character
SHA to the exact commit and **View workflow** to the run. `link` adds an HTTPS
**Details** link. Caller text stays literal.
For a later release or recovery, pass the full `commit` from the verified
artifact receipt. **View workflow** still opens the confirming run.
Supply `text` even with `blocks`: screen readers and notifications use it.
Keep the complete escaped message within 4,000 characters. `blocks` accepts
a JSON array of up to 49 dividers or sections and headers with only
`{"type":"plain_text","text":"..."}` as their `text` object. The action
puts `title` in the context line when using custom blocks.
Send public-safe text only: debug logs include payloads.

Invalid inputs, Slack errors and missing confirmation fail the step.
`delivered` is `true` only with a confirmed timestamp. A timeout can follow
a successful post. Inspect the channel before retrying.

To test a pin change, set `SLACK_ACTION_CHECKOUT` to the absolute path of a
clean checkout of the pinned [Slack action](https://github.com/slackapi/slack-github-action)
and run `node --test .github/actions/slack/slack.test.mjs`. The test replaces
`fetch` and disables network access for the bundle.

## Pinned versions

`actions/links` runs one pinned lychee version on every runner: an image digest
on Linux, a sha256-checked release archive on macOS. Renovate does not update
these pins, so an upgrade moves them in one commit: the image tag and digest,
and the release tag and each macOS asset's sha256
(`gh release view <tag> -R <owner>/<repo> --json assets` lists them).
`mise run verify` fails when they name different versions.

Renovate moves the uinaf scan pin in
[`actions/scan`](.github/actions/scan/action.yml). Callers get it with the next
release here.

## Verify

```bash
pnpm install
mise run verify
```

`pnpm exec oxfmt '**/*.md'` fixes Markdown formatting. CI runs the same task
and `actions/links` and `actions/scan`
([`verify.yml`](.github/workflows/verify.yml)).

## License

[MIT](LICENSE)

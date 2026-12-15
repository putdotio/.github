import { appendFileSync } from "node:fs";

const {
  BOT_TOKEN,
  CHANNEL_ID,
  TEXT,
  TITLE,
  STATUS,
  LINK,
  THREAD_TS,
  BLOCKS,
  GITHUB_REPOSITORY,
  GITHUB_REF,
  GITHUB_SHA,
  GITHUB_SERVER_URL,
  GITHUB_RUN_ID,
} = process.env;

function invalid(input) {
  console.error(`::error::Missing or invalid Slack ${input}`);
  process.exit(1);
}

function plain(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function block(value) {
  if (value?.type === "divider" && Object.keys(value).length === 1) return value;
  const { type, text } = value ?? {};
  if (
    !["header", "section"].includes(type) ||
    Object.keys(value).length !== 2 ||
    text?.type !== "plain_text" ||
    Object.keys(text).length !== 2 ||
    typeof text.text !== "string" ||
    !text.text.trim()
  )
    invalid("blocks");
  const content = plain(text.text);
  if (content.length > (type === "header" ? 150 : 3000)) invalid("blocks");
  return { type, text: { type: "plain_text", text: content } };
}

if (!/^(?:xoxe\.)?xoxb-[\w-]+$/.test(BOT_TOKEN)) invalid("bot-token");
if (!/^[CG][A-Z0-9]{8,}$/.test(CHANNEL_ID)) invalid("channel-id");
if (!TEXT?.trim()) invalid("text");
if (THREAD_TS && !/^\d{10,}\.\d{6}$/.test(THREAD_TS)) invalid("thread-ts");
if (
  LINK &&
  (!/^https:\/\/[^\s<>\\]+$/i.test(LINK) ||
    !URL.canParse(LINK) ||
    new URL(LINK).username ||
    new URL(LINK).password)
)
  invalid("link");

const run = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
const context = [LINK, `${GITHUB_REPOSITORY} ${GITHUB_REF} ${GITHUB_SHA}`, run];
const lines = [TITLE, STATUS, TEXT, ...context].filter(Boolean);
const payload = {
  channel: CHANNEL_ID,
  text: plain(lines.join("\n")),
  mrkdwn: false,
  link_names: false,
  unfurl_links: false,
  unfurl_media: false,
};
if (THREAD_TS) payload.thread_ts = THREAD_TS;
if (BLOCKS) {
  let blocks;
  try {
    blocks = JSON.parse(BLOCKS);
  } catch {
    invalid("blocks");
  }
  if (!Array.isArray(blocks) || !blocks.length || blocks.length > 49) invalid("blocks");
  const footer = [TITLE, STATUS, ...context].filter(Boolean).join("\n");
  payload.blocks = [
    ...blocks.map(block),
    block({ type: "section", text: { type: "plain_text", text: footer } }),
  ];
}
if (payload.text.length > 4000) invalid("text including context");
const json = JSON.stringify(payload);
if (Buffer.byteLength(json) > 100000) invalid("payload size");
appendFileSync(process.env.GITHUB_OUTPUT, `payload=${json}\n`);

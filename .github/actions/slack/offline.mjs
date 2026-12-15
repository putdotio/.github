import assert from "node:assert/strict";

globalThis.fetch = async (url, options) => {
  console.log("POST");
  assert.equal(String(url), "https://slack.com/api/chat.postMessage");
  assert.equal(options.method, "POST");
  assert.equal(
    new Headers(options.headers).get("authorization"),
    `Bearer ${process.env.INPUT_TOKEN}`,
  );
  const data = new URLSearchParams(options.body);
  const payload = JSON.parse(process.env.INPUT_PAYLOAD);
  for (const [key, value] of Object.entries(payload)) {
    assert.equal(data.get(key), Array.isArray(value) ? JSON.stringify(value) : String(value));
  }
  console.log(`fixture: ${process.env.SCENARIO}`);
  switch (process.env.SCENARIO) {
    case "success":
      return Response.json({ ok: true, ts: "1700000000.000001" });
    case "rejected":
      return Response.json({ ok: false, error: "not_in_channel" });
    case "timeout":
      throw new DOMException("Timed out", "TimeoutError");
    case "limited":
      return new Response("", { status: 429, headers: { "retry-after": "1" } });
  }
};

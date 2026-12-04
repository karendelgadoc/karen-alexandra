// Cloudflare Email Worker for studio@karenalexandra.com
//
// Email Routing sends studio@ to this worker, which:
//   1. forwards every message to Karen's Gmail (studio@ keeps working as an inbox);
//   2. when Karen replies to a Sunday "Fashion news pitches" email, also posts
//      her reply to the site, which writes the pitches she approved.
//
// Secret WORKER_SECRET must equal CLOUDFLARE_WORKER_SECRET in Vercel. Never write
// the value into this file: the repository is public.
// Deploy: workers/wrangler.toml (`npx wrangler deploy -c workers/wrangler.toml`).

const FORWARD_TO = "karendelgadoc2@gmail.com";
const KAREN = "karendelgadoc2@gmail.com";
const INBOUND_URL = "https://karenalexandra.com/api/fashion-news/inbound";

function extractPlainText(raw) {
  // Handle multipart: find text/plain section
  const boundary = raw.match(/boundary="?([^"\r\n;]+)"?/i)?.[1];
  if (boundary) {
    const parts = raw.split("--" + boundary);
    for (const part of parts) {
      if (/content-type:\s*text\/plain/i.test(part)) {
        const bodyStart = part.search(/\r?\n\r?\n/);
        if (bodyStart !== -1) return part.slice(bodyStart).trim();
      }
    }
  }
  // Non-multipart: everything after headers
  const headerEnd = raw.search(/\r?\n\r?\n/);
  return headerEnd !== -1 ? raw.slice(headerEnd).trim() : raw;
}

export default {
  async email(message, env) {
    const subject = message.headers.get("subject") ?? "";
    const isPitchReply =
      message.from.toLowerCase().includes(KAREN) && /fashion news pitches/i.test(subject);

    // Read the raw message first: forward() and the body stream can't both
    // consume it, so take a copy before forwarding.
    let raw = "";
    if (isPitchReply) {
      raw = await new Response(message.raw).text();
    }

    // Karen's own approval replies don't need to land back in her inbox.
    if (!isPitchReply) {
      await message.forward(env.FORWARD_TO || FORWARD_TO);
      return;
    }

    const res = await fetch(INBOUND_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Worker-Secret": env.WORKER_SECRET,
      },
      body: JSON.stringify({
        data: { from: message.from, to: message.to, text: extractPlainText(raw) },
      }),
    });
    if (!res.ok) {
      // Let Karen know rather than failing silently.
      message.setReject(`Approval not received by the site (HTTP ${res.status}). Please try again later.`);
    }
  },
};

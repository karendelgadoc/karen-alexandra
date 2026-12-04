// Cloudflare Email Worker — pitches@karenalexandra.com
// Receives Karen's approval replies and calls the fashion-news inbound webhook.
// Deploy via Cloudflare dashboard → Workers & Pages → Create Worker → paste this.
// Set the Worker's secret WORKER_SECRET to the same value as CLOUDFLARE_WORKER_SECRET
// in Vercel. Never write the value into this file: the repository is public.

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
    // Only process emails from Karen's Gmail
    if (!message.from.includes("karendelgadoc2@gmail.com")) return;

    // Read raw email bytes
    const reader = message.raw.getReader();
    const chunks = [];
    let result = await reader.read();
    while (!result.done) {
      chunks.push(result.value);
      result = await reader.read();
    }
    const total = chunks.reduce((s, c) => s + c.length, 0);
    const bytes = new Uint8Array(total);
    let pos = 0;
    for (const c of chunks) { bytes.set(c, pos); pos += c.length; }
    const raw = new TextDecoder().decode(bytes);

    const text = extractPlainText(raw);

    await fetch("https://karenalexandra.com/api/fashion-news/inbound", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Worker-Secret": env.WORKER_SECRET,
      },
      body: JSON.stringify({
        data: {
          from: message.from,
          to: message.to,
          text,
        },
      }),
    });
  },
};

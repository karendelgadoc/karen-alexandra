// Cloudflare Email Worker for studio@karenalexandra.com
//
// Email Routing sends studio@ to this worker, which forwards every message to
// Karen's Gmail, so studio@ keeps working as a normal inbox.
//
// Exactly one kind of message is also passed to the site: Karen's own reply to
// an automated Sunday pitch email. Everything else (any other sender, any other
// subject, anything not cryptographically signed by Gmail) is only forwarded
// and never reaches the site. A message counts as a pitch reply only if ALL hold:
//   - envelope sender and From header are Karen's Gmail address;
//   - Gmail's DKIM signature verified (Cloudflare's Authentication-Results);
//   - it is a reply (Re: subject + In-Reply-To/References headers);
//   - the subject is "Re: Fashion news pitches — YYYY-MM-DD" (the date names
//     the batch; the site only acts on pending pitches of that batch).
//
// Secret WORKER_SECRET must equal CLOUDFLARE_WORKER_SECRET in Vercel. Never write
// the value into this file: the repository is public.
// Deploy: npx wrangler deploy -c workers/wrangler.toml

const FORWARD_TO = "karendelgadoc2@gmail.com";
const KAREN = "karendelgadoc2@gmail.com";
const INBOUND_URL = "https://karenalexandra.com/api/fashion-news/inbound";
const PITCH_REPLY_SUBJECT = /^\s*(re|aw|rv|r)\s*:\s*fashion news pitches\s*[—–-]\s*(\d{4}-\d{2}-\d{2})\s*$/i;

// Decode RFC 2047 encoded-words (=?UTF-8?Q?...?= / =?UTF-8?B?...?=), which
// mail clients use for subjects with characters such as an em dash.
function decodeHeader(value) {
  return (value ?? "")
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (whole, charset, enc, text) => {
      try {
        let bytes;
        if (enc.toLowerCase() === "b") {
          bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
        } else {
          const s = text.replace(/_/g, " ");
          const out = [];
          for (let i = 0; i < s.length; i++) {
            if (s[i] === "=" && /^[0-9a-f]{2}$/i.test(s.slice(i + 1, i + 3))) {
              out.push(parseInt(s.slice(i + 1, i + 3), 16));
              i += 2;
            } else {
              out.push(s.charCodeAt(i));
            }
          }
          bytes = Uint8Array.from(out);
        }
        return new TextDecoder(charset).decode(bytes);
      } catch {
        return whole;
      }
    });
}

function addressOf(header) {
  const m = (header ?? "").match(/<([^>]+)>/);
  return (m ? m[1] : header ?? "").trim().toLowerCase();
}

// Cloudflare Email Routing verifies DKIM on arrival and records the result.
function gmailDkimPassed(headers) {
  const results = [headers.get("authentication-results"), headers.get("arc-authentication-results")]
    .filter(Boolean)
    .join(" ; ")
    .toLowerCase();
  return /dkim=pass[^;]*header\.(d=gmail\.com|i=@gmail\.com)/.test(results);
}

function pitchBatchDate(message) {
  const h = message.headers;
  if (message.from.trim().toLowerCase() !== KAREN) return null;
  if (addressOf(h.get("from")) !== KAREN) return null;
  if (!gmailDkimPassed(h)) return null;
  if (!h.get("in-reply-to") && !h.get("references")) return null;
  const m = decodeHeader(h.get("subject")).match(PITCH_REPLY_SUBJECT);
  return m ? m[2] : null;
}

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
    const batchDate = pitchBatchDate(message);

    // Not a verified pitch reply: behave like a normal inbox.
    if (!batchDate) {
      await message.forward(env.FORWARD_TO || FORWARD_TO);
      return;
    }

    const raw = await new Response(message.raw).text();
    const res = await fetch(INBOUND_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Worker-Secret": env.WORKER_SECRET,
      },
      body: JSON.stringify({
        data: { from: KAREN, batch_date: batchDate, text: extractPlainText(raw) },
      }),
    });
    if (!res.ok) {
      // Tell Karen rather than failing silently.
      message.setReject(`Approval not received by the site (HTTP ${res.status}). Please try again later.`);
    }
  },
};

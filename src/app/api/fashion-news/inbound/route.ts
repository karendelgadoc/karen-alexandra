import { NextRequest, NextResponse } from "next/server";
import { after } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { Webhook } from "svix";
import Anthropic from "@anthropic-ai/sdk";
import { getServerClient } from "@/lib/supabase";
import { writeAndPublish, type FashionNewsPitch } from "@/lib/fashion-news-writer";

// ── Inbound email webhook ──────────────────────────────────────────────────────
// Karen replies "approved" (or "1 and 3") to the Sunday pitch email.
// A Cloudflare Email Worker (workers/email-router.js) receives the reply at
// studio@karenalexandra.com and calls this endpoint with an X-Worker-Secret
// header that must equal CLOUDFLARE_WORKER_SECRET. A Resend/Svix-signed
// webhook (RESEND_WEBHOOK_SECRET) is accepted as an alternative.
// Every request must pass one of the two checks: this route publishes
// articles, so an unauthenticated call is always refused.

export const runtime = "nodejs";
// Writing each approved article (source fetches + a long model call) runs in
// after(); give the function the Hobby plan's maximum so it isn't cut off.
export const maxDuration = 300;

function secretsMatch(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function isAuthorized(request: NextRequest, rawBody: string): boolean {
  // Option A: Cloudflare Email Worker shared secret
  const workerSecret = process.env.CLOUDFLARE_WORKER_SECRET;
  const incomingWorkerSecret = request.headers.get("x-worker-secret");
  if (workerSecret && incomingWorkerSecret) {
    return secretsMatch(incomingWorkerSecret, workerSecret);
  }

  // Option B: Resend/Svix HMAC signature
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET;
  if (webhookSecret) {
    try {
      new Webhook(webhookSecret).verify(rawBody, {
        "svix-id": request.headers.get("svix-id") ?? "",
        "svix-timestamp": request.headers.get("svix-timestamp") ?? "",
        "svix-signature": request.headers.get("svix-signature") ?? "",
      });
      return true;
    } catch {
      return false;
    }
  }

  // Neither check could run: refuse.
  return false;
}

// Strip quoted reply chains so we only parse Karen's actual words
function extractReplyText(text: string): string {
  const lines = text.split("\n");
  const replyLines: string[] = [];
  for (const line of lines) {
    // Stop at quoted-email markers
    if (line.startsWith(">")) break;
    if (/^On .+wrote:/.test(line)) break;
    if (/^From:.*karenalexandra\.com/.test(line)) break;
    if (line.includes("---------- Forwarded message")) break;
    replyLines.push(line);
  }
  return replyLines.join("\n").trim();
}

async function parseApproval(
  replyText: string,
  availablePitchNumbers: number[]
): Promise<{ approved: number[]; notes: string }> {
  if (!replyText || availablePitchNumbers.length === 0) {
    return { approved: [], notes: "" };
  }

  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  const result = await anthropic.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 300,
    messages: [
      {
        role: "user",
        content: `Karen replied to a fashion news pitch email. Parse her intent.

Available pitch numbers: [${availablePitchNumbers.join(", ")}]

Her reply:
"""
${replyText.slice(0, 500)}
"""

Return ONLY a JSON object (no markdown, no explanation):
{"approved": [<pitch numbers she wants written>], "notes": "<any specific notes or changes she mentioned, empty string if none>"}

Rules:
- "approved", "all", "yes", "go for it", "love them all" → approved = all available numbers
- "1 and 2", "#1 #3", "first and third", "one and three" → those specific numbers
- "not #2", "skip the last one" → exclude those, include the rest
- If unclear, approve all
- notes = anything specific about tone, angle, changes she wants`,
      },
    ],
  });

  const text = result.content[0].type === "text" ? result.content[0].text.trim() : "";
  try {
    // The model sometimes wraps the JSON in a ```json fence: take the object itself.
    const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
    const parsed = JSON.parse(json) as { approved: number[]; notes: string };
    const validApproved = (parsed.approved ?? []).filter((n) =>
      availablePitchNumbers.includes(n)
    );
    return {
      // An empty list means she declined them all.
      approved: validApproved,
      notes: parsed.notes ?? "",
    };
  } catch {
    // If parsing fails, approve everything and pass her own words on as notes.
    return { approved: availablePitchNumbers, notes: replyText.slice(0, 500) };
  }
}

export async function POST(request: NextRequest) {
  // 1. Read raw body for signature verification
  const rawBody = await request.text();

  // 2. Verify request authenticity — always required
  if (!isAuthorized(request, rawBody)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // 3. Parse payload — Resend inbound wraps email data under `data`
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const emailData = (payload.data ?? payload) as Record<string, unknown>;
  const from = String(emailData.from ?? "");
  const textBody = String(emailData.text ?? emailData.plain ?? "");

  // 4. Verify sender is Karen
  if (!from.includes("karendelgadoc2@gmail.com")) {
    return NextResponse.json({ ok: true }); // silently ignore
  }

  // 5. Only a reply to a pitch email counts: it names its batch, either as
  //    batch_date (email worker) or in the subject "Re: Fashion news pitches — YYYY-MM-DD".
  const subject = String(emailData.subject ?? "");
  const batchDate =
    typeof emailData.batch_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(emailData.batch_date)
      ? emailData.batch_date
      : subject.match(/^\s*re\s*:\s*fashion news pitches\s*[—–-]\s*(\d{4}-\d{2}-\d{2})\s*$/i)?.[1];
  if (!batchDate) {
    return NextResponse.json({ ok: true }); // not a pitch reply: ignore
  }

  // 6. Get that batch's pending pitches
  const db = getServerClient();
  const { data: pitchRows, error: fetchError } = await db
    .from("fashion_news_pitches")
    .select("*")
    .eq("status", "pending")
    .eq("batch_date", batchDate)
    .order("pitch_number", { ascending: true });

  if (fetchError || !pitchRows || pitchRows.length === 0) {
    // Nothing pending in that batch — nothing to approve
    return NextResponse.json({ ok: true });
  }

  const latestBatchDate = batchDate;
  const batchPitches = pitchRows as FashionNewsPitch[];
  const pitchNumbers = batchPitches.map((p) => p.pitch_number);

  // 7. Parse Karen's approval
  const replyText = extractReplyText(textBody);
  const { approved, notes } = await parseApproval(replyText, pitchNumbers);

  if (approved.length === 0) {
    return NextResponse.json({ ok: true });
  }

  // 8. Mark approved pitches in DB immediately
  await db
    .from("fashion_news_pitches")
    .update({ status: "approved", notes: notes || null, approved_at: new Date().toISOString() })
    .eq("batch_date", latestBatchDate)
    .in("pitch_number", approved);

  // The rows were read before her notes were saved: carry the notes over so
  // the writer sees them.
  const approvedPitches = batchPitches
    .filter((p) => approved.includes(p.pitch_number))
    .map((p) => ({ ...p, notes: notes || null }));

  // 9. Return 200 now so the sender doesn't retry
  const res = NextResponse.json({ ok: true, approved: approved.length });

  // 10. Write and publish the approved articles in the background, all at
  //     once, so several articles fit in the function's time limit.
  after(async () => {
    await Promise.allSettled(
      approvedPitches.map(async (pitch) => {
        try {
          const slug = await writeAndPublish(pitch);
          console.log(`[fashion-news] Published: ${slug}`);
        } catch (err) {
          console.error(`[fashion-news] Failed to write pitch ${pitch.pitch_number}:`, err);
          // Record the failure; the daily publish job retries it.
          await db
            .from("fashion_news_pitches")
            .update({ last_error: String(err).slice(0, 500) })
            .eq("id", pitch.id);
        }
      })
    );
  });

  return res;
}

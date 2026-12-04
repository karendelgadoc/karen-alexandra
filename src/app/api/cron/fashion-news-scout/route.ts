import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { Resend } from "resend";
import { getServerClient } from "@/lib/supabase";

// ── Sunday fashion-news scout ──────────────────────────────────────────────────
// Vercel cron (vercel.json, Sundays). Claude searches the past week's luxury
// fashion news, picks 3–5 stories that suit the site, saves them as pending
// rows in fashion_news_pitches and emails them to Karen. She replies to
// studio@karenalexandra.com; the email worker passes it to /api/fashion-news/inbound, which reads it and
// writes the approved articles.
//
// Protected by CRON_SECRET (Vercel sends it as "Authorization: Bearer …").
// Run it by hand with:
//   curl -H "Authorization: Bearer $CRON_SECRET" https://karenalexandra.com/api/cron/fashion-news-scout
// Add ?force=1 to send a new batch even if today's was already sent.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Web searches + one long model turn: allow the Hobby plan's maximum.
export const maxDuration = 300;

const MODEL = "claude-opus-5-5";
const FROM_ADDRESS = "Karen Alexandra <studio@karenalexandra.com>";
const TO_ADDRESS = "karendelgadoc2@gmail.com";
const REPLY_TO = "studio@karenalexandra.com";

interface Pitch {
  headline: string;
  angle: string;
  why_fit: string;
  sources: string[];
}

function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false; // never run unprotected
  const given = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const SUBMIT_TOOL: Anthropic.Beta.BetaTool = {
  name: "submit_pitches",
  description:
    "Submit the final list of 3 to 5 fashion news pitches. Call this once, after researching.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      pitches: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            headline: { type: "string", description: "Working headline, editorial, 50–80 chars" },
            angle: {
              type: "string",
              description: "2–3 sentences: the cultural or business reading Karen would take — not a news summary",
            },
            why_fit: {
              type: "string",
              description: "1–2 sentences on why this suits karenalexandra.com readers",
            },
            sources: {
              type: "array",
              items: { type: "string" },
              description: "2–4 URLs of specific articles about this story that you found in search results (never a section, topic or home page), editorial outlets preferred",
            },
          },
          required: ["headline", "angle", "why_fit", "sources"],
        },
      },
    },
    required: ["pitches"],
  },
};

function validPitches(input: unknown): Pitch[] {
  const list = (input as { pitches?: unknown })?.pitches;
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (p): p is Pitch =>
        typeof p?.headline === "string" &&
        typeof p?.angle === "string" &&
        typeof p?.why_fit === "string" &&
        Array.isArray(p?.sources)
    )
    .map((p) => ({
      headline: p.headline.trim(),
      angle: p.angle.trim(),
      why_fit: p.why_fit.trim(),
      sources: p.sources.filter((s) => typeof s === "string" && /^https?:\/\//.test(s)).slice(0, 4),
    }))
    .filter((p) => p.headline && p.angle && p.sources.length > 0)
    .slice(0, 5);
}

async function scoutPitches(today: string, recentTitles: string[]): Promise<Pitch[]> {
  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  const messages: Anthropic.Beta.BetaMessageParam[] = [
    {
      role: "user",
      content: `Today is ${today}. Find this week's luxury fashion news for karenalexandra.com and pitch 3 to 5 stories to Karen.

About the site: Karen Alexandra writes luxury fashion news as a hybrid of Business of Fashion-style reporting and a personal editorial voice — observational, literary, quietly opinionated. Readers care about luxury houses, craft, heritage, creative director moves, brand strategy, notable collaborations, launches and the culture around them. Skip celebrity gossip, sales roundups, fast fashion and anything older than about ten days.

Already published recently (do not pitch these again):
${recentTitles.length ? recentTitles.map((t) => `- ${t}`).join("\n") : "- (none)"}

Search the web for news from the past seven days. Prefer stories with a real angle beyond the announcement and with coverage from at least two editorial outlets (Business of Fashion, WWD, Vogue, Dazed, Hypebeast, The Guardian, Financial Times, Surface, Wallpaper and similar). Only cite URLs that appeared in your search results, and only links to articles about that specific story, never section, topic or home pages.

When you have your picks, call submit_pitches once with them.`,
    },
  ];

  // Server-side web search may pause a long turn; resend to let it continue.
  for (let round = 0; round < 4; round++) {
    const response = await anthropic.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-06-01"],
      fallbacks: [{ model: "claude-opus-4-8" }],
      tools: [
        { type: "web_search_20260209", name: "web_search", max_uses: 8 },
        SUBMIT_TOOL,
      ],
      messages,
    });

    if (response.stop_reason === "refusal") {
      throw new Error(`Model declined: ${response.stop_details?.category ?? "unknown"}`);
    }

    const submit = response.content.find(
      (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use" && b.name === "submit_pitches"
    );
    if (submit) return validPitches(submit.input);

    if (response.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: response.content });
      continue;
    }

    // Finished without calling the tool: ask once more for the submission.
    messages.push({ role: "assistant", content: response.content });
    messages.push({ role: "user", content: "Please call submit_pitches now with your picks." });
  }

  throw new Error("Scout finished without submitting pitches");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildEmail(pitches: Pitch[], today: string): { subject: string; html: string; text: string } {
  const subject = `Fashion news pitches - ${today}`;

  const htmlItems = pitches
    .map(
      (p, i) => `
    <div style="margin:0 0 28px">
      <p style="margin:0 0 6px;font-size:18px"><strong>${i + 1}. ${escapeHtml(p.headline)}</strong></p>
      <p style="margin:0 0 6px"><em>Angle:</em> ${escapeHtml(p.angle)}</p>
      <p style="margin:0 0 6px"><em>Why it fits:</em> ${escapeHtml(p.why_fit)}</p>
      <p style="margin:0;font-size:13px">${p.sources
        .map((s) => `<a href="${escapeHtml(s)}">${escapeHtml(new URL(s).hostname.replace(/^www\./, ""))}</a>`)
        .join(" · ")}</p>
    </div>`
    )
    .join("");

  const html = `
  <div style="font-family:Georgia,serif;max-width:620px;color:#1a1a1a;line-height:1.5">
    <p>Good morning, Karen. Here are this week's fashion news pitches.</p>
    ${htmlItems}
    <hr style="border:none;border-top:1px solid #ddd;margin:24px 0"/>
    <p style="font-size:14px"><strong>To approve, just reply to this email.</strong><br/>
    "Approved" writes all of them; "1 and 3" writes only those. Add any notes on angle or tone in the same reply.
    Approved articles are written and published to the site automatically.</p>
  </div>`;

  const text = [
    "Good morning, Karen. Here are this week's fashion news pitches.",
    "",
    ...pitches.flatMap((p, i) => [
      `${i + 1}. ${p.headline}`,
      `Angle: ${p.angle}`,
      `Why it fits: ${p.why_fit}`,
      `Sources: ${p.sources.join(" ")}`,
      "",
    ]),
    'To approve, reply to this email: "approved" for all, or e.g. "1 and 3". Add notes in the same reply.',
  ].join("\n");

  return { subject, html, text };
}

export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const force = new URL(req.url).searchParams.get("force") === "1";
  const db = getServerClient();
  const today = new Date().toISOString().split("T")[0];

  // Don't send a second batch if the cron is retried the same day.
  const { count: existing } = await db
    .from("fashion_news_pitches")
    .select("id", { count: "exact", head: true })
    .eq("batch_date", today);
  if (existing && !force) {
    return NextResponse.json({ ok: true, skipped: "batch already sent today" });
  }

  try {
    const { data: recent } = await db
      .from("blog_posts")
      .select("title")
      .eq("category", "fashion-news")
      .order("date", { ascending: false })
      .limit(15);
    const recentTitles = (recent ?? []).map((r) => String(r.title));

    const pitches = await scoutPitches(today, recentTitles);
    if (pitches.length === 0) throw new Error("No usable pitches returned");

    // A forced re-run replaces today's pending batch so the numbers in the
    // newest email match the rows the reply handler reads.
    if (force) {
      await db.from("fashion_news_pitches").delete().eq("batch_date", today).eq("status", "pending");
    }

    const { error: insertError } = await db.from("fashion_news_pitches").insert(
      pitches.map((p, i) => ({
        batch_date: today,
        pitch_number: i + 1,
        headline: p.headline,
        angle: p.angle,
        why_fit: p.why_fit,
        sources: p.sources,
        status: "pending",
      }))
    );
    if (insertError) throw new Error(`DB insert failed: ${insertError.message}`);

    const { subject, html, text } = buildEmail(pitches, today);
    const resend = new Resend(process.env.RESEND_API_KEY);
    const { error: mailError } = await resend.emails.send({
      from: FROM_ADDRESS,
      to: TO_ADDRESS,
      replyTo: REPLY_TO,
      subject,
      html,
      text,
    });
    if (mailError) throw new Error(`Email failed: ${mailError.message}`);

    return NextResponse.json({ ok: true, pitches: pitches.length });
  } catch (err) {
    console.error("[fashion-news-scout]", err);
    return NextResponse.json({ ok: false, error: String(err).slice(0, 300) }, { status: 500 });
  }
}

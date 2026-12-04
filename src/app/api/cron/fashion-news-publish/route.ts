import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { getServerClient } from "@/lib/supabase";
import { writeAndPublish, type FashionNewsPitch } from "@/lib/fashion-news-writer";
import { repairFashionNewsImages } from "@/lib/fashion-news-repair";

// ── Daily safety net for approved fashion-news pitches ─────────────────────────
// Writes and publishes any pitch Karen approved that has no article yet: for
// example when the inbound function ran out of time or a model call failed.
// Pitches approved in the last 15 minutes are left alone, since the inbound
// function may still be writing them. It also copies images of recent
// fashion-news posts that still point at other sites into storage.
//
// Vercel cron (vercel.json, daily), protected by CRON_SECRET. Can also be run
// from Vercel → Settings → Cron Jobs → Run.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_PER_RUN = 4;

function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const a = Buffer.from(req.headers.get("authorization") ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getServerClient();
  const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const { data, error } = await db
    .from("fashion_news_pitches")
    .select("*")
    .eq("status", "approved")
    .is("article_slug", null)
    .or(`approved_at.is.null,approved_at.lt.${cutoff}`)
    .order("batch_date", { ascending: true })
    .order("pitch_number", { ascending: true })
    .limit(MAX_PER_RUN);

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
  const pitches = (data ?? []) as FashionNewsPitch[];

  const results = await Promise.allSettled(
    pitches.map(async (pitch) => {
      try {
        return await writeAndPublish(pitch);
      } catch (err) {
        await db
          .from("fashion_news_pitches")
          .update({ last_error: String(err).slice(0, 500) })
          .eq("id", pitch.id);
        throw err;
      }
    })
  );

  const published = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  const imagesFixed = await repairFashionNewsImages();
  return NextResponse.json({
    ok: true,
    published,
    failed: results.length - published.length,
    imagesFixed,
  });
}

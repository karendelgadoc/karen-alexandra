// Daily 06:00 UTC trigger for /api/cron/madrid-events on Netlify (vercel.json
// "crons" only works on Vercel). It also touches the database every day,
// which keeps the free Supabase project from being paused for inactivity.
import type { Config } from "@netlify/functions";

export default async () => {
  const base = process.env.URL ?? "https://karenalexandra.com";
  const res = await fetch(`${base}/api/cron/madrid-events`, {
    headers: process.env.CRON_SECRET ? { Authorization: `Bearer ${process.env.CRON_SECRET}` } : {},
  });
  console.log(`[madrid-events-cron] ${res.status}`);
  return new Response(null, { status: res.ok ? 200 : 502 });
};

export const config: Config = { schedule: "0 6 * * *" };

import { NextRequest, NextResponse } from "next/server";
import { getFooterContent, upsertPageContent } from "@/lib/page-content-db";
import { requireAdmin } from "@/lib/admin-guard";

export async function GET(request: NextRequest) {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  const content = await getFooterContent();
  return NextResponse.json(content);
}

export async function PUT(request: NextRequest) {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  try {
    const body = await request.json();
    await upsertPageContent("footer", body);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

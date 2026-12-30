import { NextRequest } from "next/server";
import { readAdminSession } from "@/lib/admin/auth";
import { auditLocalHtml } from "@/lib/audit";
import { configuredHtmlDir, readAsset } from "@/lib/localHtml";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 代理本地 HTML 程序同目录的相对资源（读原文件，不落盘、不复制） */
export async function GET(
  req: NextRequest,
  { params }: { params: { path: string[] } }
) {
  const s = readAdminSession(req);
  if (!s || s.r === "user") {
    auditLocalHtml(req, "denied", "asset");
    return new Response("无权限", { status: 403 });
  }

  const dir = configuredHtmlDir();
  if (!dir) return new Response("Not found", { status: 404 });
  const rel = decodeURIComponent((params.path || []).join("/"));
  const hit = readAsset(dir, rel);
  if (!hit) return new Response("Not found", { status: 404 });
  return new Response(hit.data as unknown as BodyInit, {
    headers: { "Content-Type": hit.type, "Cache-Control": "no-store" },
  });
}

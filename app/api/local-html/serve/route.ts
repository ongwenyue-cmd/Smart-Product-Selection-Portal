import { NextRequest } from "next/server";
import { readAdminSession } from "@/lib/admin/auth";
import { auditLocalHtml } from "@/lib/audit";
import { readConfiguredHtml } from "@/lib/localHtml";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 返回固化的本地 HTML 程序内容；相对资源由 /api/local-html/asset/ 代理原目录 */
export async function GET(req: NextRequest) {
  const s = readAdminSession(req);
  if (!s || s.r === "user") {
    auditLocalHtml(req, "denied", "serve html");
    return new Response("无权限", { status: 403 });
  }
  auditLocalHtml(req, "view", "serve html");

  const hit = readConfiguredHtml();
  if (!hit) {
    return new Response(
      '<html><head><meta charset="utf-8"></head><body style="font:14px sans-serif;padding:24px;color:#555">尚未配置本地价格查询程序，或文件已不存在。请点击顶部「选择程序位置」重新指定。</body></html>',
      { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }
    );
  }
  // 注入 base，使 HTML 内相对路径（css/js/img）走 asset 代理到原文件目录
  const baseTag = '<base href="/api/local-html/asset/" />';
  const html = /<head[^>]*>/i.test(hit.html)
    ? hit.html.replace(/<head[^>]*>/i, (m) => m + baseTag)
    : baseTag + hit.html;
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

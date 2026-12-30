import { NextRequest, NextResponse } from "next/server";
import { readAdminSession } from "@/lib/admin/auth";
import { auditLocalHtml } from "@/lib/audit";
import {
  browseLocalDir,
  clearLocalHtmlPath,
  configuredPathStatus,
  setLocalHtmlPath,
} from "@/lib/localHtml";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 价格查询仅工程师与超管可用（三级用户排除） */
function allowed(req: NextRequest): boolean {
  const s = readAdminSession(req);
  return !!s && s.r !== "user";
}

export async function GET(req: NextRequest) {
  if (!allowed(req)) {
    auditLocalHtml(req, "denied", "GET config");
    return NextResponse.json({ error: "无权限" }, { status: 403 });
  }
  return Response.json(configuredPathStatus());
}

/**
 * action:
 *  - set   固化路径（body.path）
 *  - clear 清除配置
 *  - browse 浏览目录（body.dir），返回子目录与 html 文件
 */
export async function PUT(req: NextRequest) {
  if (!allowed(req)) {
    auditLocalHtml(req, "denied", "PUT config");
    return NextResponse.json({ ok: false, error: "无权限" }, { status: 403 });
  }
  try {
    const body = await req.json() as { action?: string; path?: string; dir?: string };
    const action = body.action || "set";
    if (action === "set") {
      const result = setLocalHtmlPath(String(body.path || ""));
      auditLocalHtml(req, result.ok ? "set-path" : "denied", String(body.path || ""));
      return Response.json(result, { status: result.ok ? 200 : 400 });
    }
    if (action === "clear") {
      clearLocalHtmlPath();
      auditLocalHtml(req, "clear-path");
      return Response.json({ ok: true });
    }
    if (action === "browse") {
      auditLocalHtml(req, "browse", String(body.dir || ""));
      return Response.json(browseLocalDir(body.dir));
    }
    return Response.json({ ok: false, error: "未知操作" }, { status: 400 });
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}

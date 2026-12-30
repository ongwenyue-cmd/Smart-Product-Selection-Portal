import { NextRequest, NextResponse } from "next/server";
import { readAdminSession } from "@/lib/admin/auth";
import { loadLines } from "@/lib/rag/productLineStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 书架清单（只有名字，不含文档内容）：
 * 工程师模式的「检索范围」下拉要用它，所以登录即可读；
 * 知识库文档本身仍由 /api/kb 限制在一级权限。
 */
export async function GET(req: NextRequest) {
  if (!readAdminSession(req)) {
    return NextResponse.json({ lines: [] }, { status: 401 });
  }
  return NextResponse.json({
    lines: loadLines()
      .filter((l) => l.zh)
      .map((l) => ({ zh: l.zh, en: l.en || l.zh, sublines: (l.sublines || []).map((s) => s.zh) })),
  });
}

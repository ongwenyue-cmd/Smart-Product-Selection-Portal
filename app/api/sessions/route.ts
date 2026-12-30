import { NextRequest, NextResponse } from "next/server";
import { readAdminSession } from "@/lib/admin/auth";
import {
  getSession,
  listSessions,
  removeAll,
  removeSession,
  saveMany,
  saveSession,
  type SessionMeta,
} from "@/lib/sessionStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 会话历史：一律按登录账号隔离，账号之间互不可见 */
function whoami(req: NextRequest): string | null {
  const s = readAdminSession(req);
  return s?.u || null;
}

const denied = () =>
  NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });

export async function GET(req: NextRequest) {
  const user = whoami(req);
  if (!user) return denied();
  const id = req.nextUrl.searchParams.get("id");
  if (id) {
    const session = getSession(user, id);
    return NextResponse.json({ ok: !!session, session });
  }
  return NextResponse.json({ ok: true, sessions: listSessions(user) });
}

export async function PUT(req: NextRequest) {
  const user = whoami(req);
  if (!user) return denied();
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "bad-json" }, { status: 400 });
  }
  // 批量导入（首次迁移浏览器旧记录）：{ bulk: SessionMeta[] }
  const bulk = (body as { bulk?: unknown })?.bulk;
  if (Array.isArray(bulk)) {
    const n = saveMany(user, bulk as SessionMeta[]);
    return NextResponse.json({ ok: true, imported: n });
  }
  const payload = body as SessionMeta & { messages?: unknown[] };
  // 空白会话直接忽略：不算错误，也不落盘（否则左栏会堆一串「新会话」）
  if (Array.isArray(payload?.messages) && payload.messages.length === 0) {
    return NextResponse.json({ ok: true, skipped: "empty" });
  }
  const saved = saveSession(user, payload);
  if (!saved) return NextResponse.json({ ok: false, error: "bad-session" }, { status: 400 });
  return NextResponse.json({ ok: true, id: saved.id });
}

export async function DELETE(req: NextRequest) {
  const user = whoami(req);
  if (!user) return denied();
  const sp = req.nextUrl.searchParams;
  if (sp.get("all") === "1") {
    const mode = sp.get("mode");
    removeAll(user, mode === "engineer" ? "engineer" : mode === "customer" ? "customer" : undefined);
    return NextResponse.json({ ok: true });
  }
  const id = sp.get("id");
  if (!id) return NextResponse.json({ ok: false, error: "missing-id" }, { status: 400 });
  removeSession(user, id);
  return NextResponse.json({ ok: true });
}

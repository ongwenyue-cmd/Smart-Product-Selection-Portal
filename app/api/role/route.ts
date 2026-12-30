import { NextRequest } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { isSuperSession } from "@/lib/admin/auth";
import { pick, reqLang } from "@/lib/api-lang";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FILE = path.join(process.cwd(), "data", "role", "role_prompt.md");
const BACKUP = FILE + ".bak";

function readContent(): string {
  try {
    return fs.readFileSync(FILE, "utf8");
  } catch {
    return "";
  }
}

export async function GET(req: NextRequest) {
  if (!isSuperSession(req)) {
    return Response.json(
      { error: pick(reqLang(req), "仅超级管理员可查看角色设定", "Only the super admin can view the role settings") },
      { status: 401 }
    );
  }
  const content = readContent();
  let updated_at = "";
  try { updated_at = fs.statSync(FILE).mtime.toISOString(); } catch { /* 文件不存在 */ }
  return Response.json({ content, updated_at, file: "data/role/role_prompt.md" });
}

export async function PUT(req: NextRequest) {
  const lang = reqLang(req);
  if (!isSuperSession(req)) {
    return Response.json(
      { ok: false, error: pick(lang, "仅超级管理员可编辑角色设定", "Only the super admin can edit the role settings") },
      { status: 401 }
    );
  }
  try {
    const body = await req.json() as { content?: string };
    const content = body.content || "";
    if (content.trim().length < 200) {
      return Response.json(
        { ok: false, error: pick(lang, "设定内容过短（至少 200 字）", "Content is too short (200 characters minimum)") },
        { status: 400 }
      );
    }
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const previous = readContent();
    if (previous) fs.writeFileSync(BACKUP, previous, "utf8");
    fs.writeFileSync(FILE, content, "utf8");
    return Response.json({ ok: true, updated_at: new Date().toISOString(), backed_up: !!previous });
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}

import { NextRequest, NextResponse } from "next/server";
import {
  addUser, deleteUser, isSuperSession, listUsers, readAdminSession, updateUser,
} from "@/lib/admin/auth";
import type { UserRole } from "@/lib/admin/roles";
import { pick, reqLang } from "@/lib/api-lang";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const deny = (lang: "zh" | "en") =>
  NextResponse.json({ error: pick(lang, "仅超级管理员可管理账号", "Super admin only") }, { status: 403 });

const errorText = (code: string | undefined, lang: "zh" | "en") => {
  const zh: Record<string, string> = {
    invalid_username: "账号只支持 2-32 位字母、数字、点、下划线或短横线",
    weak_password: "密码至少 8 位",
    invalid_role: "角色无效",
    duplicate_username: "账号已存在",
    not_found: "账号不存在",
    last_super_admin: "不能降级或删除最后一个超级管理员",
    protected_user: "不能删除内置超管或当前登录账号",
  };
  const en: Record<string, string> = {
    invalid_username: "Use 2-32 letters, digits, dot, underscore or hyphen",
    weak_password: "Password must be at least 8 characters",
    invalid_role: "Invalid role",
    duplicate_username: "Username already exists",
    not_found: "User not found",
    last_super_admin: "Cannot demote or delete the last super admin",
    protected_user: "Cannot delete the built-in admin or your own account",
  };
  return (lang === "zh" ? zh : en)[code || ""] || pick(lang, "操作失败", "Operation failed");
};

export async function GET(req: NextRequest) {
  const lang = reqLang(req);
  if (!isSuperSession(req)) return deny(lang);
  return NextResponse.json({ users: listUsers() });
}

export async function POST(req: NextRequest) {
  const lang = reqLang(req);
  if (!isSuperSession(req)) return deny(lang);
  const body = (await req.json().catch(() => ({}))) as {
    username?: string; password?: string; displayName?: string; role?: UserRole;
  };
  const result = addUser({
    username: body.username || "",
    password: body.password || "",
    displayName: body.displayName,
    role: body.role || "user",
  });
  if (!result.ok) {
    return NextResponse.json({ error: errorText(result.error, lang) }, { status: 400 });
  }
  return NextResponse.json({ ok: true, user: result.user });
}

export async function PUT(req: NextRequest) {
  const lang = reqLang(req);
  if (!isSuperSession(req)) return deny(lang);
  const body = (await req.json().catch(() => ({}))) as {
    id?: string; displayName?: string; role?: UserRole; password?: string;
  };
  const result = updateUser(String(body.id || ""), {
    ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
    ...(body.role !== undefined ? { role: body.role } : {}),
    ...(body.password ? { password: body.password } : {}),
  });
  if (!result.ok) {
    return NextResponse.json({ error: errorText(result.error, lang) }, { status: 400 });
  }
  return NextResponse.json({ ok: true, user: result.user });
}

export async function DELETE(req: NextRequest) {
  const lang = reqLang(req);
  if (!isSuperSession(req)) return deny(lang);
  const id = req.nextUrl.searchParams.get("id") || "";
  const me = readAdminSession(req)?.u || "";
  const result = deleteUser(id, me);
  if (!result.ok) {
    return NextResponse.json({ error: errorText(result.error, lang) }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}

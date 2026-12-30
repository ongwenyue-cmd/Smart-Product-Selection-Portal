import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_COOKIE,
  adminCookieOptions,
  authenticate,
  createSessionToken,
  ensureUsersSeeded,
  readAdminSession,
  sessionNeedsTouch,
  touchSessionToken,
} from "@/lib/admin/auth";
import { pick, reqLang } from "@/lib/api-lang";
import {
  CAPTCHA_COOKIE, clearLoginFailures, loginGuard, recordLoginFailure, verifyCaptcha,
} from "@/lib/captcha";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 当前登录状态；有活动时顺带续签空闲计时（?probe=1 只查询不续签，供前端判断是否已被踢） */
export async function GET(req: NextRequest) {
  // 首次启动：登录页一加载就把内置账号与初始凭据落盘（幂等，已有则只做一次 stat）
  ensureUsersSeeded();
  const session = readAdminSession(req);
  if (!session) return NextResponse.json({ authenticated: false });
  const res = NextResponse.json({
    authenticated: true,
    username: session.u,
    role: session.r,
  });
  const probe = req.nextUrl.searchParams.get("probe") === "1";
  if (!probe && sessionNeedsTouch(session)) {
    res.cookies.set(ADMIN_COOKIE, touchSessionToken(session), adminCookieOptions(req));
  }
  return res;
}

/** 三级账号登录 */
export async function POST(req: NextRequest) {
  const lang = reqLang(req);
  let body: { username?: string; password?: string; captcha?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: pick(lang, "请求格式不正确", "Invalid request format") },
      { status: 400 }
    );
  }

  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim()
    || req.headers.get("x-real-ip") || "unknown";
  const guard = loginGuard(ip);
  if (guard.locked) {
    return NextResponse.json(
      { error: pick(lang, "尝试次数过多，请稍后再试", "Too many attempts. Please try again later.") },
      { status: 429 }
    );
  }

  const captchaId = req.cookies.get(CAPTCHA_COOKIE)?.value || "";
  if (!verifyCaptcha(captchaId, body.captcha || "")) {
    return NextResponse.json(
      { error: pick(lang, "验证码错误或已过期", "Invalid or expired captcha") },
      { status: 400 }
    );
  }

  const username = (body.username || "").trim();
  const password = body.password || "";
  if (!username || !password) {
    return NextResponse.json(
      { error: pick(lang, "请输入账号和密码", "Enter both username and password") },
      { status: 400 }
    );
  }
  const user = authenticate(username, password);
  if (!user) {
    const failed = recordLoginFailure(ip);
    const message = failed.waitSeconds > 0
      ? pick(lang, "失败次数过多，已锁定 15 分钟", "Too many failures. Locked for 15 minutes.")
      : `${pick(lang, "账号或密码错误", "Incorrect username or password")}（${pick(lang, "剩余尝试", "remaining")} ${5 - failed.fails}）`;
    return NextResponse.json(
      { error: message },
      { status: failed.waitSeconds > 0 ? 429 : 401 }
    );
  }

  clearLoginFailures(ip);
  const res = NextResponse.json({ ok: true, username: user.username, role: user.role });
  res.cookies.set(ADMIN_COOKIE, createSessionToken(user.username, user.role), adminCookieOptions(req));
  res.cookies.set(CAPTCHA_COOKIE, "", { ...adminCookieOptions(req), maxAge: 0 });
  return res;
}

/** 退出登录 */
export async function DELETE(req: NextRequest) {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(ADMIN_COOKIE, "", { ...adminCookieOptions(req), maxAge: 0 });
  return res;
}

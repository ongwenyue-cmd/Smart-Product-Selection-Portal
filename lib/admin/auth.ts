import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { NextRequest } from "next/server";
import type { UserRole } from "./roles";

/**
 * 三级账号体系（超管 / 工程师 / 用户）。
 * 账号库：data/config/users.json（密码只存 scrypt 盐值哈希，不存明文）。
 * 首次访问会自动播种 3 个初始账号；之后以文件为准，可由超管在「用户管理」中增删改。
 */
export const ADMIN_COOKIE = "portal_admin_session";

/**
 * 会话签名密钥：环境变量优先；否则从 data/config/session-secret.json 读取，
 * 首次启动生成强随机值（不再回落到公开密码，避免被伪造 Cookie）。
 * 上线务必设置 ADMIN_SESSION_SECRET，并确保该密钥文件不随代码分发。
 */
const SECRET_FILE = path.join(process.cwd(), "data", "config", "session-secret.json");
function loadSessionSecret(): string {
  const fromEnv = (process.env.ADMIN_SESSION_SECRET || "").trim();
  if (fromEnv) return fromEnv;
  try {
    if (fs.existsSync(SECRET_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SECRET_FILE, "utf8")) as { secret?: unknown };
      if (typeof parsed.secret === "string" && parsed.secret.length >= 32) return parsed.secret;
    }
  } catch {
    /* 读取失败则重新生成 */
  }
  const secret = crypto.randomBytes(48).toString("base64url");
  try {
    fs.mkdirSync(path.dirname(SECRET_FILE), { recursive: true });
    fs.writeFileSync(SECRET_FILE, JSON.stringify({ secret }, null, 2), { encoding: "utf8", mode: 0o600 });
  } catch (e) {
    console.warn("[auth] 无法持久化会话密钥，重启后所有登录态将失效：", (e as Error).message);
  }
  return secret;
}
const SESSION_SECRET = loadSessionSecret();
/** 登录态绝对有效期：从登录那一刻起 8 小时，不因活动而延长 */
const SESSION_TTL_SECONDS = 8 * 60 * 60;
/** 空闲超时：30 分钟内没有任何带鉴权的活动，登录态作废（下次请求即 401） */
export const IDLE_TTL_SECONDS = 30 * 60;
/** 活动后最少隔多久才重签一次 Cookie，避免每个请求都写 Set-Cookie */
const TOUCH_INTERVAL_SECONDS = 60;

/** 已知的内置默认口令；登录库里仍是这些口令时自动替换为随机强口令 */
const LEGACY_PASSWORDS: string[] = [];
const CRED_FILE = path.join(process.cwd(), "data", "config", "initial-credentials.json");
const adminUsername = () => (process.env.SUPER_ADMIN_USERNAME || "admin").trim() || "admin";
const envPasswordFor = (username: string): string => {
  if (username === adminUsername()) return process.env.SUPER_ADMIN_PASSWORD || "";
  if (username === "engineer") return process.env.ENGINEER_INITIAL_PASSWORD || "";
  if (username === "user") return process.env.USER_INITIAL_PASSWORD || "";
  return "";
};
const randomPassword = () => `Pw${crypto.randomBytes(18).toString("base64url")}!9`;
const USERS_PATH = path.join(process.cwd(), "data", "config", "users.json");

export interface UserRecord {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  passwordHash: string;
  createdAt: number;
}
export type PublicUser = Omit<UserRecord, "passwordHash">;

export interface SessionUser {
  u: string;
  r: UserRole;
  /** 登录时刻：绝对有效期起算点 */
  iat: number;
  /** 最后活动时刻：空闲超时起算点 */
  last: number;
  /** 绝对到期时刻 */
  exp: number;
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hex] = stored.split(":");
  if (!salt || !hex) return false;
  const expected = Buffer.from(hex, "hex");
  const actual = crypto.scryptSync(password, salt, expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

const safeEqual = (a: string, b: string) => {
  const x = crypto.createHash("sha256").update(a, "utf8").digest();
  const y = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(x, y);
};

/** 把随机生成的初始口令落盘，仅本地可读（0600）；上线后建议删除该文件 */
function writeCredsFile(issued: Array<{ username: string; password: string }>): void {
  if (!issued.length) return;
  try {
    fs.mkdirSync(path.dirname(CRED_FILE), { recursive: true });
    fs.writeFileSync(CRED_FILE, JSON.stringify({ generatedAt: Date.now(), credentials: issued }, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    console.warn("[auth] 已生成初始口令，凭据见 data/config/initial-credentials.json（上线后请删除）");
  } catch (e) {
    console.warn("[auth] 初始口令已生成，但凭据文件写入失败：", (e as Error).message);
  }
}

function seedUsers(): { users: UserRecord[] } {
  const now = Date.now();
  const issued: Array<{ username: string; password: string }> = [];
  const mk = (username: string, envPassword: string | undefined, displayName: string, role: UserRole): UserRecord => {
    const given = (envPassword || "").trim();
    const password = given || randomPassword();
    if (!given) issued.push({ username, password });
    return {
      id: crypto.randomUUID(),
      username,
      displayName,
      role,
      passwordHash: hashPassword(password),
      createdAt: now,
    };
  };
  const data = {
    users: [
      mk(adminUsername(), process.env.SUPER_ADMIN_PASSWORD, "超级管理员", "super_admin"),
      mk("engineer", process.env.ENGINEER_INITIAL_PASSWORD, "工程师", "engineer"),
      mk("user", process.env.USER_INITIAL_PASSWORD, "用户", "user"),
    ],
  };
  writeCredsFile(issued);
  return data;
}

/**
 * 发现用户库里仍在使用内置默认口令时，替换为随机强口令，并把本次生成的凭据
 * 写入仅本地可读的 initial-credentials.json（上线后务必删除该文件）。
 * 环境变量显式指定的口令视为运维主动设置，不替换。
 */
function migrateDefaultPasswords(data: { users?: UserRecord[] }): void {
  const issued: Array<{ username: string; password: string }> = [];
  for (const u of data.users || []) {
    if (envPasswordFor(u.username)) continue;
    if (LEGACY_PASSWORDS.some((p) => verifyPassword(p, u.passwordHash))) {
      const pw = randomPassword();
      u.passwordHash = hashPassword(pw);
      issued.push({ username: u.username, password: pw });
    }
  }
  if (!issued.length) return;
  fs.writeFileSync(USERS_PATH, JSON.stringify(data, null, 2), "utf8");
  writeCredsFile(issued);
}

function readUsers(): { users: UserRecord[] } {
  try {
    if (!fs.existsSync(USERS_PATH)) {
      const seeded = seedUsers();
      fs.mkdirSync(path.dirname(USERS_PATH), { recursive: true });
      fs.writeFileSync(USERS_PATH, JSON.stringify(seeded, null, 2), "utf8");
      return seeded;
    }
    const parsed = JSON.parse(fs.readFileSync(USERS_PATH, "utf8")) as { users?: UserRecord[] };
    if (!Array.isArray(parsed.users)) throw new Error("invalid users file");
    migrateDefaultPasswords(parsed);
    return { users: parsed.users };
  } catch {
    return seedUsers();
  }
}

/** 幂等播种内置账号：登录页加载时调用，保证「初始凭据」文件在首次登录尝试前就已生成 */
export function ensureUsersSeeded(): void {
  if (!fs.existsSync(USERS_PATH)) readUsers();
}

function saveUsers(data: { users: UserRecord[] }): void {
  fs.mkdirSync(path.dirname(USERS_PATH), { recursive: true });
  fs.writeFileSync(USERS_PATH, JSON.stringify(data, null, 2), "utf8");
}

const publicUser = (u: UserRecord): PublicUser => {
  const { passwordHash: _ignored, ...rest } = u;
  return rest;
};

export function listUsers(): PublicUser[] {
  return readUsers().users.map(publicUser);
}

function validUsername(value: string): boolean {
  return /^[A-Za-z0-9_.-]{2,32}$/.test(value);
}

export type UserMutation = { ok: boolean; error?: string; user?: PublicUser };

export function addUser(input: {
  username: string; password: string; displayName?: string; role: UserRole;
}): UserMutation {
  const username = input.username.trim();
  const password = input.password || "";
  if (!validUsername(username)) return { ok: false, error: "invalid_username" };
  if (password.length < 8) return { ok: false, error: "weak_password" };
  if (!["super_admin", "engineer", "user"].includes(input.role)) return { ok: false, error: "invalid_role" };
  const data = readUsers();
  if (data.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
    return { ok: false, error: "duplicate_username" };
  }
  const record: UserRecord = {
    id: crypto.randomUUID(),
    username,
    displayName: (input.displayName || username).trim(),
    role: input.role,
    passwordHash: hashPassword(password),
    createdAt: Date.now(),
  };
  data.users.push(record);
  saveUsers(data);
  return { ok: true, user: publicUser(record) };
}

export function updateUser(id: string, patch: {
  displayName?: string; role?: UserRole; password?: string;
}): UserMutation {
  const data = readUsers();
  const user = data.users.find((u) => u.id === id);
  if (!user) return { ok: false, error: "not_found" };
  if (patch.role !== undefined) {
    if (!["super_admin", "engineer", "user"].includes(patch.role)) return { ok: false, error: "invalid_role" };
    // 内建超管不可降级；最后一个超管也不可降级，避免把自己锁在外面
    if (user.role === "super_admin" && patch.role !== "super_admin") {
      const supers = data.users.filter((u) => u.role === "super_admin");
      if (user.username === "admin" || supers.length <= 1) return { ok: false, error: "last_super_admin" };
    }
    user.role = patch.role;
  }
  if (patch.displayName !== undefined) user.displayName = patch.displayName.trim() || user.username;
  if (patch.password !== undefined) {
    if (patch.password.length < 8) return { ok: false, error: "weak_password" };
    user.passwordHash = hashPassword(patch.password);
  }
  saveUsers(data);
  return { ok: true, user: publicUser(user) };
}

export function deleteUser(id: string, currentUsername: string): { ok: boolean; error?: string } {
  const data = readUsers();
  const user = data.users.find((u) => u.id === id);
  if (!user) return { ok: false, error: "not_found" };
  if (user.username === "admin" || user.username === currentUsername) return { ok: false, error: "protected_user" };
  if (user.role === "super_admin" && data.users.filter((u) => u.role === "super_admin").length <= 1) {
    return { ok: false, error: "last_super_admin" };
  }
  data.users = data.users.filter((u) => u.id !== id);
  saveUsers(data);
  return { ok: true };
}

export function authenticate(username: string, password: string): PublicUser | null {
  const data = readUsers();
  const found = data.users.find((u) => safeEqual(u.username, username));
  if (found && verifyPassword(password, found.passwordHash)) return publicUser(found);
  // 兼容环境变量超管：仅在显式设置了 SUPER_ADMIN_PASSWORD 时才启用兜底，
  // 且不再内置默认口令，避免迁移后被公开口令绕过
  const envUser = adminUsername();
  const envPass = process.env.SUPER_ADMIN_PASSWORD || "";
  if (envPass && safeEqual(username, envUser) && safeEqual(password, envPass)) {
    return {
      id: "env-super-admin",
      username: envUser,
      displayName: "超级管理员",
      role: "super_admin",
      createdAt: 0,
    };
  }
  return null;
}

/** 兼容旧调用名 */
export const verifyCredentials = (username: string, password: string): boolean =>
  !!authenticate(username, password);

function sign(body: string): string {
  return crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
}

function signPayload(payload: SessionUser): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${sign(body)}`;
}

export function createSessionToken(username: string, role: UserRole): string {
  const now = Math.floor(Date.now() / 1000);
  return signPayload({
    u: username,
    r: role,
    iat: now,
    last: now,
    exp: now + SESSION_TTL_SECONDS,
  });
}

/**
 * 续签：登录时刻与绝对到期时间保持不变，只把「最后活动」推到当前，
 * 因此活跃用户不会在 8 小时内被踢，但也绝不会超过 8 小时。
 */
export function touchSessionToken(session: SessionUser): string {
  return signPayload({ ...session, last: Math.floor(Date.now() / 1000) });
}

/** 距上次活动已超过重签间隔（1 分钟）才需要重签，减少 Set-Cookie 次数 */
export function sessionNeedsTouch(session: SessionUser): boolean {
  const now = Math.floor(Date.now() / 1000);
  return now - (session.last || 0) > TOUCH_INTERVAL_SECONDS;
}

export function verifySessionToken(token?: string | null): SessionUser | null {
  if (!token) return null;
  const [body, signature] = token.split(".");
  if (!body || !signature) return null;
  const expected = sign(body);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionUser;
    if (!payload.u || !["super_admin", "engineer", "user"].includes(payload.r)) return null;
    const now = Math.floor(Date.now() / 1000);
    // 1) 绝对有效期
    if (!payload.exp || payload.exp <= now) return null;
    // 2) 空闲超时：老版本 Token 没有 iat/last，用 exp 反推登录时刻
    const last = payload.last || payload.iat || (payload.exp - SESSION_TTL_SECONDS);
    if (!last || now - last > IDLE_TTL_SECONDS) return null;
    return payload;
  } catch {
    return null;
  }
}

export function readAdminSession(req: NextRequest): SessionUser | null {
  const session = verifySessionToken(req.cookies.get(ADMIN_COOKIE)?.value);
  if (!session) return null;
  // 账号被删除或角色被调整后，旧 cookie 立即失效，不必等 8 小时到期
  const current = readUsers().users.find((u) => safeEqual(u.username, session.u));
  if (current) return current.role === session.r ? session : null;
  const envUser = adminUsername();
  return safeEqual(session.u, envUser) && session.r === "super_admin" ? session : null;
}

/** 写操作只允许超级管理员 */
export function isSuperSession(req: NextRequest): boolean {
  return readAdminSession(req)?.r === "super_admin";
}

/**
 * 登录 Cookie 选项。
 * secure 按实际请求协议判定：HTTPS（直连或反代带 x-forwarded-proto=https）时开启；
 * 裸 IP / HTTP 部署时保持关闭，否则生产模式下浏览器拒绝设置 Cookie 导致无法登录。
 */
export function adminCookieOptions(req?: { headers?: { get(name: string): string | null } }) {
  const proto = req?.headers?.get("x-forwarded-proto") || "";
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
    secure: proto === "https" || process.env.FORCE_SECURE_COOKIES === "1",
  };
}

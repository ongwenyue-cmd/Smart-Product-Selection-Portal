import fs from "node:fs";
import path from "node:path";

/**
 * 服务端会话历史：按账号落盘，换浏览器/换地址/换电脑都不丢。
 * 目录：data/sessions/<账号>/index.json（元信息）+ <会话id>.json（消息正文）。
 * 消息单独成文件的原因：登录时只需要列表，正文按需拉，避免首屏几 MB。
 */
export type SessionMode = "customer" | "engineer";

export interface SessionMeta {
  id: string;
  title: { zh: string; en: string };
  updatedAt: number;
  mode: SessionMode;
  messages?: unknown[];
}

const ROOT = path.join(process.cwd(), "data", "sessions");
/** 单账号最多保留的会话数（超出的按时间淘汰） */
const MAX_SESSIONS = 80;
/** 单会话最多保留的消息条数与单条长度（超出截断，避免撑爆磁盘与首屏） */
const MAX_MSGS = 40;
const MAX_LEN = 5000;
/** 列表接口里顺带返回消息的最近会话数 */
const WITH_MESSAGES = 6;

const safeUser = (u: string) =>
  (u || "").replace(/[^a-zA-Z0-9_@.-]/g, "_").slice(0, 60) || "anon";
const safeId = (id: string) =>
  (id || "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) || "SESSION";

const userDir = (u: string) => path.join(ROOT, safeUser(u));
const indexFile = (u: string) => path.join(userDir(u), "index.json");
const msgFile = (u: string, id: string) => path.join(userDir(u), `${safeId(id)}.json`);

/**
 * 原子写：先写临时文件再 rename，避免写一半被读到。
 * 目录保持 755（next build 会 scandir，目录不可读会导致构建失败），
 * 文件显式 600：只有应用账号（portal）能读，系统里其他账号读不到会话内容。
 */
function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data), { encoding: "utf8", mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

function readIndex(user: string): SessionMeta[] {
  try {
    const raw = fs.readFileSync(indexFile(user), "utf8");
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as SessionMeta[]) : [];
  } catch {
    return [];
  }
}

/** 只留必要字段，防止客户端塞进来奇怪的键把索引撑坏 */
function normalizeMeta(input: SessionMeta): SessionMeta | null {
  if (!input || typeof input.id !== "string" || !input.id) return null;
  const zh = input.title?.zh || "新会话";
  const en = input.title?.en || zh;
  return {
    id: input.id,
    title: { zh: String(zh).slice(0, 120), en: String(en).slice(0, 120) },
    updatedAt: Number(input.updatedAt) || Date.now(),
    mode: input.mode === "engineer" ? "engineer" : "customer",
  };
}

function slimMessages(input: unknown): unknown[] {
  if (!Array.isArray(input)) return [];
  return input.slice(-MAX_MSGS).map((m) => {
    if (!m || typeof m !== "object") return m;
    const row = m as Record<string, unknown>;
    const text = typeof row.text === "string" ? row.text : "";
    return text.length > MAX_LEN ? { ...row, text: `${text.slice(0, MAX_LEN)}…` } : row;
  });
}

/** 列表：元信息全给，只有最近几个会话带消息正文 */
export function listSessions(user: string): SessionMeta[] {
  const index = readIndex(user)
    .filter((m) => m && typeof m.id === "string")
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, MAX_SESSIONS);
  return index.map((m, i) => (i < WITH_MESSAGES ? { ...m, messages: getSession(user, m.id)?.messages || [] } : m));
}

/** 单个会话（含消息正文） */
export function getSession(user: string, id: string): SessionMeta | null {
  const meta = readIndex(user).find((m) => m.id === id);
  if (!meta) return null;
  let messages: unknown[] = [];
  try {
    const raw = fs.readFileSync(msgFile(user, id), "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) messages = parsed;
  } catch {
    /* 消息文件缺失时返回空，列表仍可用 */
  }
  return { ...meta, messages };
}

/** 写入/更新一个会话：元信息进索引，消息单独成文件 */
export function saveSession(user: string, input: SessionMeta): SessionMeta | null {
  const meta = normalizeMeta(input);
  if (!meta) return null;
  // 空白会话一律不入库：登录/刷新会造出一条空会话，存上来左栏就会堆一串「新会话」
  if (Array.isArray(input.messages) && input.messages.length === 0) return null;
  const index = readIndex(user);
  const at = index.findIndex((m) => m.id === meta.id);
  if (at >= 0) index[at] = { ...index[at], ...meta };
  else index.unshift(meta);

  if (input.messages !== undefined) writeJson(msgFile(user, meta.id), slimMessages(input.messages));

  // 超出上限：删最旧的会话，连同消息文件一起清掉
  const sorted = index.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const kept = sorted.slice(0, MAX_SESSIONS);
  sorted.slice(MAX_SESSIONS).forEach((m) => {
    try { fs.rmSync(msgFile(user, m.id), { force: true }); } catch {}
  });
  writeJson(indexFile(user), kept);
  return meta;
}

/** 批量导入（首次迁移浏览器里的旧记录） */
export function saveMany(user: string, list: SessionMeta[]): number {
  let n = 0;
  for (const item of list) {
    if (saveSession(user, item)) n += 1;
  }
  return n;
}

export function removeSession(user: string, id: string): void {
  const index = readIndex(user).filter((m) => m.id !== id);
  writeJson(indexFile(user), index);
  try { fs.rmSync(msgFile(user, id), { force: true }); } catch {}
}

/** 清空会话；给 mode 时只清该模式，另一模式保留 */
export function removeAll(user: string, mode?: SessionMode): void {
  if (!mode) {
    try { fs.rmSync(userDir(user), { recursive: true, force: true }); } catch {}
    return;
  }
  const index = readIndex(user);
  const drop = index.filter((m) => (m.mode === "engineer" ? "engineer" : "customer") === mode);
  drop.forEach((m) => {
    try { fs.rmSync(msgFile(user, m.id), { force: true }); } catch {}
  });
  writeJson(indexFile(user), index.filter((m) => !drop.some((d) => d.id === m.id)));
}

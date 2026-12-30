import fs from "node:fs";
import path from "node:path";

/**
 * 服务端会话记忆：按 sessionId 保存最近问答，作为前端未传 history 时的兜底。
 * 落盘到 data/chat/，服务重启后仍可承接；每条截断，最多保留 12 条。
 */
export interface Turn {
  role: "user" | "assistant";
  content: string;
  at: number;
}

const MAX_TURNS = 12;
const MAX_LEN = 1500;

function dir(): string {
  return path.join(process.cwd(), "data", "chat");
}

function fileOf(sessionId: string): string {
  return path.join(dir(), sessionId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) + ".json");
}

export function getHistory(sessionId: string): Turn[] {
  if (!sessionId) return [];
  try {
    const raw = fs.readFileSync(fileOf(sessionId), "utf8");
    const arr = JSON.parse(raw) as Turn[];
    return Array.isArray(arr) ? arr.slice(-MAX_TURNS) : [];
  } catch {
    return [];
  }
}

export function appendTurn(sessionId: string, role: "user" | "assistant", content: string): void {
  if (!sessionId || !content?.trim()) return;
  try {
    fs.mkdirSync(dir(), { recursive: true });
    const turns = getHistory(sessionId);
    turns.push({ role, content: content.trim().slice(0, MAX_LEN), at: Date.now() });
    fs.writeFileSync(fileOf(sessionId), JSON.stringify(turns.slice(-MAX_TURNS), null, 0), "utf8");
  } catch {
    // 会话记忆失败不影响主回答
  }
}

export function clearHistory(sessionId: string): void {
  try {
    fs.unlinkSync(fileOf(sessionId));
  } catch {
    // 不存在则忽略
  }
}

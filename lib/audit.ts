import fs from "node:fs";
import path from "node:path";
import type { NextRequest } from "next/server";
import { readAdminSession } from "@/lib/admin/auth";

/** 价格查询访问审计：记录谁在何时做了什么，追加到 data/logs/local-html-audit.log */
const LOG_FILE = path.join(process.cwd(), "data", "logs", "local-html-audit.log");

export function auditLocalHtml(
  req: NextRequest,
  action: "view" | "asset" | "browse" | "set-path" | "clear-path" | "denied",
  detail = ""
): void {
  write(req, LOG_FILE, action, detail);
}

/** 对话框附件审计：谁传了什么、抽了多少字、为什么被拒 */
const attachLog = () => path.join(process.cwd(), "data", "logs", "attachment-audit.log");
export function auditAttachment(
  req: NextRequest,
  action: "upload" | "upload-failed" | "reject-image" | "reject-empty-text" | "denied",
  detail = ""
): void {
  write(req, attachLog(), action, detail);
}

function write(req: NextRequest, file: string, action: string, detail: string): void {
  try {
    const s = readAdminSession(req);
    const user = s?.u || "anonymous";
    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      "-";
    const line = `${new Date().toISOString()}\t${user}\t${ip}\t${action}\t${detail.slice(0, 300)}\n`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, line, { encoding: "utf8" });
  } catch {
    /* 审计失败不影响主业务 */
  }
}

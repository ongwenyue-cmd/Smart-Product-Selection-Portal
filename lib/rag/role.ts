import fs from "node:fs";
import path from "node:path";

/**
 * Agent 角色设定运行时读取器。
 * 真正可编辑的设定文件是 data/role/role_prompt.md（工程师模式面板直接改它）。
 * 不再把长提示词硬编码在 TS 里，避免改一次就要重新构建。
 */
export const ROLE_FILE = path.join(process.cwd(), "data", "role", "role_prompt.md");

const FALLBACK = `你是产品选型和报价助理。严格基于知识库选型与报价，不编造型号、参数或价格；需求模糊时先追问关键参数；价格查不到时回答「未找到该型号的价格信息」。`;

export function getRolePrompt(): string {
  try {
    const text = fs.readFileSync(ROLE_FILE, "utf8").trim();
    return text.length > 200 ? text : FALLBACK;
  } catch {
    return FALLBACK;
  }
}

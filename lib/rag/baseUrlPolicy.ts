/**
 * 模型接口地址（baseUrl）白名单。
 *
 * 为什么需要：模型清单里的 baseUrl 是可编辑的，而每次调用都会带上真实 API Key 的
 * Authorization 头。若有人把 baseUrl 指向自己的服务器（拿到超管账号、或被诱导改配置），
 * Key 就被"合法地"外带出去了。所以出网之前必须先过白名单。
 *
 * 两条来源，取并集：
 *   1. 内置常见厂商（DEFAULT_HOSTS），不限于 DeepSeek —— 后面接别的模型不用改代码；
 *   2. 环境变量 MODEL_ALLOWED_HOSTS（逗号分隔），支持 *.example.com 通配，
 *      用于私有部署 / 自建代理 / 本地 Ollama。
 *
 * 校验只比对 host（域名），协议必须是 http/https。
 */

/** 内置厂商域名：新增厂商优先走环境变量，确属常用再往这里加 */
export const DEFAULT_HOSTS = [
  // DeepSeek
  "api.deepseek.com",
  // OpenAI / Azure OpenAI
  "api.openai.com",
  "*.openai.azure.com",
  // 国内主流
  "dashscope.aliyuncs.com",
  "api.moonshot.cn",
  "open.bigmodel.cn",
  "api.minimax.chat",
  "ark.cn-beijing.volces.com",
  "qianfan.baidubce.com",
  "api.baichuan-ai.com",
  "api.lingyiwanwu.com",
  "api.stepfun.com",
  "api.siliconflow.cn",
  // 海外聚合 / 其他
  "openrouter.ai",
  "api.together.xyz",
  "api.anthropic.com",
];

/** 当前生效的白名单（内置 + 环境变量追加，去重保序） */
export function allowedHosts(): string[] {
  const fromEnv = String(process.env.MODEL_ALLOWED_HOSTS || "")
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return Array.from(new Set([...DEFAULT_HOSTS, ...fromEnv]));
}

function hostOf(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    return u.hostname.toLowerCase();
  } catch {
    return "";
  }
}

function hostMatches(host: string, rule: string): boolean {
  if (!host || !rule) return false;
  if (rule.startsWith("*.")) {
    const suffix = rule.slice(2);
    return host === suffix || host.endsWith(`.${suffix}`);
  }
  return host === rule;
}

export type BaseUrlCheck = { ok: true; value: string } | { ok: false; error: string };

/** 校验并规范化 baseUrl（去掉尾部斜杠） */
export function checkBaseUrl(raw: unknown): BaseUrlCheck {
  const baseUrl = String(raw || "").trim().replace(/\/+$/, "");
  if (!baseUrl) return { ok: false, error: "请填写接口地址" };
  if (!/^https?:\/\/[^\s]+$/i.test(baseUrl)) {
    return { ok: false, error: "接口地址需以 http:// 或 https:// 开头" };
  }
  const host = hostOf(baseUrl);
  if (!host) return { ok: false, error: "接口地址格式不正确" };
  if (!allowedHosts().some((rule) => hostMatches(host, rule))) {
    return {
      ok: false,
      error: `接口地址不在白名单内（${host}）。需要接入新的模型厂商时，请在服务器 .env.local 追加 MODEL_ALLOWED_HOSTS=${host} 后重启服务（可用 *.example.com 通配）。`,
    };
  }
  return { ok: true, value: baseUrl };
}

export function isAllowedBaseUrl(raw: unknown): boolean {
  return checkBaseUrl(raw).ok;
}

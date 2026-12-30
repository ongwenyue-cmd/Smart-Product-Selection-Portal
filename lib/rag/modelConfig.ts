import fs from "node:fs";
import path from "node:path";
import { allowedHosts, checkBaseUrl, isAllowedBaseUrl } from "./baseUrlPolicy";

/**
 * 运行时模型清单：界面上可配置多个 OpenAI 兼容模型，随时切换当前使用哪一个。
 * 每个模型有「显示名称 name」与「模型标识 model」两个字段：改名不影响真正调用的模型。
 * 落盘 data/config/model.json，改完立即生效。
 * 一个自定义模型都没配时，回落到环境变量 DEEPSEEK_MODEL / DEEPSEEK_BASE_URL / DEEPSEEK_API_KEY。
 */
export interface ModelEntry {
  id: string;
  /** 界面显示名，可改；空则等于 model */
  name: string;
  /** 真正发给接口的模型标识 */
  model: string;
  baseUrl: string;
  apiKey: string;
}

interface Store {
  models: ModelEntry[];
  activeId: string;
}

const FILE = path.join(process.cwd(), "data", "config", "model.json");

export const ENV_CONFIG = {
  model: process.env.DEEPSEEK_MODEL || "deepseek-v4-flash",
  baseUrl: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
  apiKey: process.env.DEEPSEEK_API_KEY || "",
};

const normBase = (u: unknown) => String(u || "").trim().replace(/\/+$/, "");
const normKey = (k: unknown) => String(k || "").trim();
const cleanModel = (m: string) => m.trim().slice(0, 80);
const cleanName = (n: string) => n.trim().slice(0, 40);

function validModelName(model: string): string {
  if (!model) return "请填写模型名称";
  if (!/^[A-Za-z0-9._:\/-]+$/.test(model)) return "模型名称只能包含字母、数字与 . _ : / - ，且不超过 80 字符";
  return "";
}

function readStore(): Store {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, "utf8")) as Partial<Store> & Partial<ModelEntry>;
    if (Array.isArray(raw.models)) {
      const models: ModelEntry[] = raw.models
        .filter((m) => m && typeof m.model === "string" && m.model.trim())
        .slice(0, 20)
        .map((m, i) => {
          const model = cleanModel(String(m.model));
          return {
            id: String(m.id || `m${i + 1}`),
            name: cleanName(String(m.name || "")) || model,
            model,
            baseUrl: normBase(m.baseUrl) || ENV_CONFIG.baseUrl,
            apiKey: normKey(m.apiKey),
          };
        })
        // 兜底：即使有人手改 model.json 塞入非白名单地址，也不让它参与调用，
        // 否则带 key 的请求会打到那个地址上（界面新增时已拦，这里防作弊）
        .filter((m) => {
          if (isAllowedBaseUrl(m.baseUrl)) return true;
          console.warn(`[model] 忽略不在白名单内的接口地址：${m.baseUrl}（模型 ${m.model}）`);
          return false;
        });
      if (!models.length) return { models: [], activeId: "" };
      const activeId = models.some((m) => m.id === raw.activeId) ? String(raw.activeId) : models[0]?.id || "";
      return { models, activeId };
    }
    // 兼容上一版单模型格式 { model, baseUrl, apiKey }
    const legacy = cleanModel(String(raw.model || ""));
    if (legacy) {
      return {
        models: [{ id: "m1", name: legacy, model: legacy, baseUrl: normBase(raw.baseUrl) || ENV_CONFIG.baseUrl, apiKey: normKey(raw.apiKey) }],
        activeId: "m1",
      };
    }
  } catch {
    // 未配置或文件损坏：按未配置处理
  }
  return { models: [], activeId: "" };
}

function writeStore(store: Store): void {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(store, null, 2), "utf8");
}

function activeOf(store: Store): ModelEntry | null {
  return store.models.find((m) => m.id === store.activeId) || store.models[0] || null;
}

/** 当前真正用于请求的配置（active 那条；没有则环境变量） */
export function getModelConfig(): { name: string; model: string; baseUrl: string; apiKey: string; source: "custom" | "env" } {
  const active = activeOf(readStore());
  if (!active) return { name: ENV_CONFIG.model, ...ENV_CONFIG, source: "env" };
  return {
    name: active.name || active.model,
    model: active.model,
    baseUrl: active.baseUrl || ENV_CONFIG.baseUrl,
    apiKey: active.apiKey || ENV_CONFIG.apiKey,
    source: "custom",
  };
}

/**
 * 给界面用：模型清单 + 当前生效项。
 * 密钥永不回传；`keyHint`（后四位）也只给超级管理员——工程师只需要清单来切换，
 * 没必要看到密钥尾巴，进一步缩小信息面。
 */
export function describeModelConfig(opts: { keyHint?: boolean } = {}) {
  const showHint = opts.keyHint === true;
  const store = readStore();
  const cfg = getModelConfig();
  return {
    name: cfg.name,
    model: cfg.model,
    baseUrl: cfg.baseUrl,
    source: cfg.source,
    envModel: ENV_CONFIG.model,
    envBaseUrl: ENV_CONFIG.baseUrl,
    activeId: activeOf(store)?.id || "",
    /** 允许填写的接口域名，界面用来提示；改厂商不用改前端 */
    allowedHosts: allowedHosts(),
    models: store.models.map((m) => {
      const key = m.apiKey || ENV_CONFIG.apiKey;
      return {
        id: m.id,
        name: m.name || m.model,
        model: m.model,
        baseUrl: m.baseUrl || ENV_CONFIG.baseUrl,
        keyConfigured: Boolean(key),
        keyHint: showHint && key ? `••••${key.slice(-4)}` : "",
        keySource: m.apiKey ? "config" : ENV_CONFIG.apiKey ? "env" : "none",
      };
    }),
  };
}

export type ModelActionResult = { ok: true; config: ReturnType<typeof describeModelConfig> } | { ok: false; error: string };

/** 新增一个模型并立即切到它；name 不填则与 model 相同 */
export function addModel(input: { name?: string; model?: string; baseUrl?: string; apiKey?: string }): ModelActionResult {
  const model = cleanModel(String(input.model || ""));
  const bad = validModelName(model);
  if (bad) return { ok: false, error: bad };
  // baseUrl 必须过白名单：配置里存的就是「key 会被发往哪里」
  const checked = checkBaseUrl(normBase(input.baseUrl) || ENV_CONFIG.baseUrl);
  if (!checked.ok) return { ok: false, error: checked.error };
  const baseUrl = checked.value;
  const store = readStore();
  if (store.models.some((m) => m.model.toLowerCase() === model.toLowerCase() && m.baseUrl === baseUrl)) {
    return { ok: false, error: "该模型已在列表中" };
  }
  if (store.models.length >= 20) return { ok: false, error: "最多保存 20 个模型" };
  const entry: ModelEntry = {
    id: `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    name: cleanName(String(input.name || "")) || model,
    model,
    baseUrl,
    apiKey: normKey(input.apiKey),
  };
  store.models.push(entry);
  store.activeId = entry.id;
  try {
    writeStore(store);
    return { ok: true, config: describeModelConfig() };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** 改显示名称：只动 name，不动真正调用的 model */
export function renameModel(id: string, name: string): ModelActionResult {
  const store = readStore();
  const target = store.models.find((m) => m.id === id);
  if (!target) return { ok: false, error: "模型不存在" };
  const next = cleanName(name);
  if (!next) return { ok: false, error: "名称不能为空" };
  target.name = next;
  try {
    writeStore(store);
    return { ok: true, config: describeModelConfig() };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** 切换当前模型 */
export function selectModel(id: string): ModelActionResult {
  const store = readStore();
  if (!store.models.some((m) => m.id === id)) return { ok: false, error: "模型不存在" };
  store.activeId = id;
  try {
    writeStore(store);
    return { ok: true, config: describeModelConfig() };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** 删除模型；删的是当前项则自动切到剩下的第一个 */
export function removeModel(id: string): ModelActionResult {
  const store = readStore();
  if (!store.models.some((m) => m.id === id)) return { ok: false, error: "模型不存在" };
  if (store.models.length <= 1) return { ok: false, error: "至少保留一个模型" };
  store.models = store.models.filter((m) => m.id !== id);
  if (store.activeId === id) store.activeId = store.models[0].id;
  try {
    writeStore(store);
    return { ok: true, config: describeModelConfig() };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * 连通性测试：用 1 个 token 真打一次 /chat/completions。
 * 只验证「这条配置能不能通」，不写任何配置。
 */
export async function testModel(input: {
  model?: string; baseUrl?: string; apiKey?: string;
}): Promise<{ ok: boolean; ms?: number; error?: string }> {
  const model = cleanModel(String(input.model || ""));
  const bad = validModelName(model);
  if (bad) return { ok: false, error: bad };
  // 连通性测试会把 key 发出去，必须先过白名单（否则就是个现成的取 key 接口）
  const checked = checkBaseUrl(normBase(input.baseUrl) || ENV_CONFIG.baseUrl);
  if (!checked.ok) return { ok: false, error: checked.error };
  const baseUrl = checked.value;
  const apiKey = normKey(input.apiKey) || ENV_CONFIG.apiKey;
  if (!apiKey) return { ok: false, error: "缺少 API Key" };

  const t0 = Date.now();
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
        stream: false,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const ms = Date.now() - t0;
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 180);
      return { ok: false, ms, error: `HTTP ${res.status}：${detail}` };
    }
    await res.json();
    return { ok: true, ms };
  } catch (e) {
    const err = e as Error;
    const msg = /timeout|abort/i.test(err.name + err.message) ? "连接超时（15 秒）" : err.message;
    return { ok: false, error: msg };
  }
}

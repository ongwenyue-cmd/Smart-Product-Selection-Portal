import { NextRequest } from "next/server";
import { readAdminSession } from "@/lib/admin/auth";
import { getModelConfig } from "@/lib/rag/modelConfig";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 当前模型的账户余额。
 * DeepSeek 的余额接口在 GET /user/balance（不在 /v1 下），返回
 * { is_available, balance_infos: [{ currency, total_balance, granted_balance, topped_up_balance }] }
 * 金额字段是字符串，这里统一转成数字再给前端。
 *
 * 结果缓存 60 秒：左栏是常驻组件，没必要每次挂载都打一次上游；
 * 用户点「刷新」会带 ?fresh=1 跳过缓存。
 */
type Balance = {
  ok: boolean;
  model: string;
  currency: string;
  total: number;
  toppedUp: number;
  granted: number;
  available: boolean;
  at: number;
  error?: string;
};

let cache: { key: string; at: number; data: Balance } | null = null;
const TTL_MS = 60_000;

function num(v: unknown): number {
  const n = Number.parseFloat(String(v ?? "0"));
  return Number.isFinite(n) ? n : 0;
}

export async function GET(req: NextRequest) {
  if (!readAdminSession(req)) {
    return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
  }

  const cfg = getModelConfig();
  if (!cfg.apiKey) {
    return Response.json({ ok: false, error: "未配置 API Key", model: cfg.name } satisfies Partial<Balance>);
  }

  const fresh = req.nextUrl.searchParams.get("fresh") === "1";
  const key = `${cfg.baseUrl}|${cfg.apiKey.slice(-6)}`;
  if (!fresh && cache && cache.key === key && Date.now() - cache.at < TTL_MS) {
    return Response.json(cache.data);
  }

  // baseUrl 可能带 /v1 后缀，余额接口在根路径下
  const root = cfg.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
  try {
    const res = await fetch(`${root}/user/balance`, {
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (!res.ok) {
      // 402 在这里不会出现（余额为 0 也返回 200 + is_available=false），
      // 401 说明 key 失效，其余按不可查处理，不把上游报文暴露给界面
      const data: Balance = {
        ok: false, model: cfg.name, currency: "", total: 0, toppedUp: 0, granted: 0,
        available: false, at: Date.now(),
        error: res.status === 401 ? "API Key 失效" : `余额接口返回 HTTP ${res.status}`,
      };
      return Response.json(data);
    }
    const raw = (await res.json()) as {
      is_available?: boolean;
      balance_infos?: Array<Record<string, unknown>>;
    };
    const infos = Array.isArray(raw.balance_infos) ? raw.balance_infos : [];
    // 优先人民币，账户只有一种币种时取第一条
    const pick = infos.find((i) => String(i.currency).toUpperCase() === "CNY") || infos[0] || {};
    const data: Balance = {
      ok: true,
      model: cfg.name,
      currency: String(pick.currency || "CNY").toUpperCase(),
      total: num(pick.total_balance),
      toppedUp: num(pick.topped_up_balance),
      granted: num(pick.granted_balance),
      available: raw.is_available !== false,
      at: Date.now(),
    };
    cache = { key, at: Date.now(), data };
    return Response.json(data);
  } catch (e) {
    const msg = (e as Error).name === "TimeoutError" ? "余额接口超时" : "余额接口不可达";
    return Response.json({
      ok: false, model: cfg.name, currency: "", total: 0, toppedUp: 0, granted: 0,
      available: false, at: Date.now(), error: msg,
    } satisfies Balance);
  }
}

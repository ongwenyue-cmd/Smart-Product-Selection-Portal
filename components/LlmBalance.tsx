"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * 模型账户余额（仅工程师模式左栏）。
 * 数据来自 /api/llm-balance（服务端持 key 调 DeepSeek 的 /user/balance），key 不下发浏览器。
 * 刷新策略：挂载拉一次，之后每 5 分钟一次；点右上角 ⟳ 立即强刷。
 */
interface Balance {
  ok: boolean;
  model: string;
  currency: string;
  total: number;
  toppedUp: number;
  granted: number;
  available: boolean;
  at: number;
  error?: string;
}

/** 低于该金额转为提醒色；只是界面提示，不影响任何业务逻辑 */
const LOW = 20;
const INTERVAL_MS = 5 * 60 * 1000;

export default function LlmBalance({ lang }: { lang: "zh" | "en" }) {
  const zh = lang === "zh";
  const [data, setData] = useState<Balance | null>(null);
  const [loading, setLoading] = useState(true);
  const [spin, setSpin] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async (fresh = false) => {
    try {
      const res = await fetch(`/api/llm-balance${fresh ? "?fresh=1" : ""}`);
      const json = (await res.json()) as Balance;
      if (alive.current) setData(json);
    } catch {
      if (alive.current) {
        setData({ ok: false, model: "", currency: "", total: 0, toppedUp: 0, granted: 0, available: false, at: Date.now(), error: zh ? "余额接口不可达" : "Balance unavailable" });
      }
    } finally {
      if (alive.current) { setLoading(false); setSpin(false); }
    }
  }, [zh]);

  useEffect(() => {
    alive.current = true;
    void load();
    const t = setInterval(() => void load(), INTERVAL_MS);
    return () => { alive.current = false; clearInterval(t); };
  }, [load]);

  const symbol = data?.currency === "USD" ? "$" : "¥";
  const isOut = !!data && (!data.ok || !data.available || data.total <= 0);
  const isLow = !!data && data.ok && data.total > 0 && data.total < LOW;
  const state = isOut ? "empty" : isLow ? "low" : "";

  const badge = isOut
    ? (zh ? "已用尽" : "Empty")
    : isLow
      ? (zh ? "偏低" : "Low")
      : (zh ? "充足" : "OK");

  return (
    <div className={`nav-balance ${state}`}>
      <div className="nav-balance-top">
        <span>{zh ? "模型余额" : "Model balance"}</span>
        <button
          className={`nav-balance-refresh ${spin ? "is-spin" : ""}`}
          title={zh ? "刷新" : "Refresh"}
          aria-label={zh ? "刷新余额" : "Refresh balance"}
          onClick={() => { setSpin(true); void load(true); }}
        >
          ⟳
        </button>
      </div>
      <div className="nav-balance-main">
        {loading
          ? <span className="nav-balance-amount placeholder">…</span>
          : <span className="nav-balance-amount">{data?.ok ? `${symbol} ${data.total.toFixed(2)}` : "—"}</span>}
        {!loading && <span className={`nav-balance-badge ${state}`}>{data?.ok ? badge : (zh ? "不可查" : "N/A")}</span>}
      </div>
      <div className="nav-balance-meta" title={data?.ok ? data.model : data?.error}>
        {data?.ok
          ? data.model
          : (data?.error || (zh ? "余额接口不可用" : "Balance unavailable"))}
      </div>
    </div>
  );
}

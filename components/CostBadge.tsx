"use client";

import { useEffect, useRef, useState } from "react";
import { usePortalStore } from "@/lib/store";
import { formatCNY, type CostInfo, type UsageInfo } from "@/lib/rag/pricing";

interface Props {
  usage: UsageInfo;
  cost: CostInfo;
}

const num = (n: number) => (n || 0).toLocaleString("en-US");

/**
 * 单轮回答的消费金额：折叠时只显示金额与 tokens，悬停或点按展开 token 明细。
 * 计费口径与 DeepSeek 官方价目一致（元 / 百万 tokens，高峰与空闲两档）。
 */
export default function CostBadge({ usage, cost }: Props) {
  const lang = usePortalStore((s) => s.lang);
  const zh = lang === "zh";
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  // 点按其它区域或按 Esc 收起明细；点击本块内部不触发，交给按钮自己切换
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const rows = [
    { key: "hit", label: zh ? "输入 · 缓存命中" : "Input · cache hit", tokens: usage.cache_hit_tokens, rate: cost.rates.hit, amount: cost.input_hit },
    { key: "miss", label: zh ? "输入 · 未命中" : "Input · cache miss", tokens: usage.cache_miss_tokens, rate: cost.rates.miss, amount: cost.input_miss },
    { key: "out", label: zh ? "输出" : "Output", tokens: usage.completion_tokens, rate: cost.rates.out, amount: cost.output },
  ].filter((r) => r.tokens > 0 || r.amount > 0);

  const periodText = cost.period === "peak"
    ? (zh ? "高峰时段" : "Peak hours")
    : (zh ? "空闲时段 · 半价" : "Off-peak · 50%");
  const rateUnit = zh ? "元/百万 tokens" : "CNY / 1M tokens";

  return (
    <div className={`msg-cost ${open ? "is-open" : ""}`} ref={boxRef}>
      <button
        className={`cost-chip ${cost.cached ? "is-cached" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={zh ? "查看 token 消耗明细" : "View token breakdown"}
      >
        <span className="cost-chip-amount">
          {cost.cached ? (zh ? "缓存命中 · 未计费" : "Cache hit · no charge") : formatCNY(cost.total)}
        </span>
        {!cost.cached && (
          <span className="cost-chip-tokens">{num(usage.prompt_tokens + usage.completion_tokens)} tokens</span>
        )}
        <span className="cost-chip-caret" aria-hidden>▾</span>
      </button>

      <div className="cost-panel" role="tooltip">
        <div className="cost-panel-head">
          <span>{zh ? "本轮消耗" : "This turn"}</span>
          <b>{cost.cached ? formatCNY(0) : formatCNY(cost.total)}</b>
        </div>
        <div className="cost-rows">
          {rows.length === 0 && (
            <div className="cost-row">
              <span className="cost-row-label">{zh ? "无 token 消耗" : "No token usage"}</span>
              <span className="cost-row-amount">{formatCNY(0)}</span>
            </div>
          )}
          {rows.map((r) => (
            <div className="cost-row" key={r.key}>
              <span className="cost-row-label">{r.label}</span>
              <span className="cost-row-calc">{num(r.tokens)} × ¥{r.rate.toFixed(2)}</span>
              <span className="cost-row-amount">{formatCNY(r.amount)}</span>
            </div>
          ))}
        </div>
        <div className="cost-panel-foot">
          <span>{cost.model} · {periodText}{usage.rounds > 1 ? (zh ? ` · ${usage.rounds} 轮调用` : ` · ${usage.rounds} calls`) : ""}</span>
          <span className="cost-panel-note">
            {zh
              ? `单价按${rateUnit}计，输入按缓存命中与否分别计价；高峰为北京时间工作日 9–12、14–18 点。`
              : `Rates per 1M tokens; input billed by cache hit/miss. Peak = Beijing weekdays 09–12 & 14–18.`}
          </span>
        </div>
      </div>
    </div>
  );
}

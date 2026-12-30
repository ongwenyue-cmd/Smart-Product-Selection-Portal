/**
 * DeepSeek 计费口径（人民币，元 / 百万 tokens）
 * 来源：https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
 *
 * 高峰时段：北京时间 周一至周五（不含法定节假日）9:00–12:00、14:00–18:00；
 * 其余时段（含周末与节假日）为空闲时段，价格为高峰的一半。
 * 此处按「周一至周五」近似判断，不校验法定节假日，明细面板中会注明。
 */

export type BillingPeriod = "peak" | "offpeak";
export type ModelTier = "flash" | "pro";

export interface UsageInfo {
  /** 输入 tokens 合计 */
  prompt_tokens: number;
  /** 输出 tokens 合计 */
  completion_tokens: number;
  total_tokens: number;
  /** 输入中命中上下文缓存的部分 */
  cache_hit_tokens: number;
  /** 输入中未命中缓存的部分 */
  cache_miss_tokens: number;
  /** 本轮实际发起的模型调用次数（Agent 可能多轮） */
  rounds: number;
}

export interface CostInfo {
  currency: "CNY";
  model: string;
  tier: ModelTier;
  period: BillingPeriod;
  /** 单价快照：元 / 百万 tokens */
  rates: { hit: number; miss: number; out: number };
  input_hit: number;
  input_miss: number;
  output: number;
  total: number;
  /** 命中答案缓存：没有真正调用模型，费用为 0 */
  cached?: boolean;
}

export const RATES: Record<ModelTier, Record<BillingPeriod, { hit: number; miss: number; out: number }>> = {
  flash: {
    peak: { hit: 0.04, miss: 2.0, out: 8.0 },
    offpeak: { hit: 0.02, miss: 1.0, out: 4.0 },
  },
  pro: {
    peak: { hit: 0.3, miss: 9.0, out: 27.0 },
    offpeak: { hit: 0.15, miss: 4.5, out: 13.5 },
  },
};

export function tierOf(model: string): ModelTier {
  return /pro/i.test(model) ? "pro" : "flash";
}

/** 按北京时间判定高峰 / 空闲（服务器时区不影响结果） */
export function periodOf(at: Date = new Date()): BillingPeriod {
  const bj = new Date(at.getTime() + 8 * 3600_000);
  const day = bj.getUTCDay(); // 0=周日 6=周六
  if (day === 0 || day === 6) return "offpeak";
  const minutes = bj.getUTCHours() * 60 + bj.getUTCMinutes();
  const morning = minutes >= 9 * 60 && minutes < 12 * 60;
  const afternoon = minutes >= 14 * 60 && minutes < 18 * 60;
  return morning || afternoon ? "peak" : "offpeak";
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const price = (tokens: number, rate: number) => (tokens / 1_000_000) * rate;

export function emptyUsage(): UsageInfo {
  return { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, cache_hit_tokens: 0, cache_miss_tokens: 0, rounds: 0 };
}

/** 累加多次调用的用量（Agent 多轮工具调用分别计费） */
export function addUsage(a: UsageInfo, b: Partial<UsageInfo>): UsageInfo {
  return {
    prompt_tokens: a.prompt_tokens + (b.prompt_tokens || 0),
    completion_tokens: a.completion_tokens + (b.completion_tokens || 0),
    total_tokens: a.total_tokens + (b.total_tokens || 0),
    cache_hit_tokens: a.cache_hit_tokens + (b.cache_hit_tokens || 0),
    cache_miss_tokens: a.cache_miss_tokens + (b.cache_miss_tokens || 0),
    rounds: a.rounds + (b.rounds || 0),
  };
}

export function estimateCost(usage: UsageInfo, model: string, at: Date = new Date()): CostInfo {
  const tier = tierOf(model);
  const period = periodOf(at);
  const rates = { ...RATES[tier][period] };
  const hit = Math.max(0, usage.cache_hit_tokens);
  const miss = Math.max(0, usage.cache_miss_tokens || usage.prompt_tokens - hit);
  const input_hit = round6(price(hit, rates.hit));
  const input_miss = round6(price(miss, rates.miss));
  const output = round6(price(Math.max(0, usage.completion_tokens), rates.out));
  return {
    currency: "CNY",
    model,
    tier,
    period,
    rates,
    input_hit,
    input_miss,
    output,
    total: round6(input_hit + input_miss + output),
  };
}

/** 命中答案缓存：未调用模型，费用为 0，但保留用量结构便于展示 */
export function zeroCost(usage: UsageInfo, model: string): CostInfo {
  const c = estimateCost(usage, model);
  return { ...c, input_hit: 0, input_miss: 0, output: 0, total: 0, cached: true };
}

/** 金额展示：小额自动加位数，避免一律显示 ¥0.0000 */
export function formatCNY(n: number): string {
  const v = Math.max(0, n || 0);
  if (v === 0) return "¥0";
  if (v >= 1) return `¥${v.toFixed(2)}`;
  if (v >= 0.01) return `¥${v.toFixed(4)}`;
  if (v >= 0.0001) return `¥${v.toFixed(5)}`;
  return `¥${v.toFixed(6)}`;
}

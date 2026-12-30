import { callLLM } from "./llmGate";
import { emptyUsage, type UsageInfo } from "./pricing";

/**
 * 检索式改写（多轮追问专用）
 *
 * 问题：search_knowledge 的 query 由模型直接给出，追问「那它的精度呢」这种句子
 * 没有型号、没有术语，向量检索会飘到别的产品上。
 * 做法：只在「句子本身不足以独立检索」时，花一次极小的模型调用把它补全；
 * 能独立检索的问题零成本放行，不增加延迟。
 */

/** 型号代号（含完整订货号）：DEMO-1000-A1 / DEMO-2000 */
const MODEL_CODE = /[A-Z]{1,5}\d{2,4}(?:-[A-Z0-9]{1,8}){1,5}/;
/** 型号族：DEMO-1000 / DEMO-2000（示例，按自身型号命名规则调整） */
const FAMILY = /\bDEMO-?\d{3,4}\b/i;
/** 指代与承接词：出现这些说明离不开上文 */
const ANAPHORA = /(它|他|这个|那个|该型号|该产品|这款|那款|此款|这种|那种|上面|上述|刚才|前面|这两个|它们|其一|还有吗|那)/;
/** 太短的句子单独拿去检索几乎没有信息量 */
const MIN_ALONE = 12;

export interface RewriteInput {
  query: string;
  /** 当前这一问的原话（模型给的 query 有时被压缩得比原话还短） */
  question: string;
  history: Array<{ role: string; content: string }>;
  model: string;
  baseUrl: string;
  apiKey: string;
  signal?: AbortSignal;
}

export interface RewriteResult {
  query: string;
  rewritten: boolean;
  /** 便于排查：skipped-model / skipped-long / rewritten / llm-failed-* */
  reason: string;
  usage: UsageInfo;
}

/** 判断是否需要改写。命中型号或句子够长且无指代时直接放行，零成本 */
export function needRewrite(query: string, history: Array<{ role: string; content: string }>): { need: boolean; reason: string } {
  const q = query.trim();
  if (!q) return { need: false, reason: "empty" };
  if (MODEL_CODE.test(q) || FAMILY.test(q)) return { need: false, reason: "skipped-has-model" };
  if (q.length >= MIN_ALONE && !ANAPHORA.test(q)) return { need: false, reason: "skipped-self-contained" };
  if (!history.length) return { need: false, reason: "skipped-no-history" };
  return { need: true, reason: "rewrite" };
}

/** 从历史里挑最近 3 条（用户 2 条 + 助手 1 条）做上下文，越短越省钱 */
function recentContext(history: Array<{ role: string; content: string }>) {
  const tail = history.slice(-4).filter((h) => h.content && h.content.trim());
  const users = tail.filter((h) => h.role === "user").slice(-2);
  const lastAssistant = [...tail].reverse().find((h) => h.role === "assistant");
  const lines: string[] = [];
  for (const u of users) lines.push(`用户：${u.content.replace(/\s+/g, " ").slice(0, 160)}`);
  if (lastAssistant) lines.push(`助手：${lastAssistant.content.replace(/\s+/g, " ").slice(0, 160)}`);
  return lines.join("\n");
}

const SYSTEM = `你是检索式改写器。输入是多轮对话的上下文和用户当前问题。
输出一行检索式：补全指代（它 / 这个 / 该型号），带上最近提到的型号代号，把口语换成产品资料里可能出现的术语。
要求：
1. 只输出检索式本身，不要引号、不要解释、不要编号，不超过 40 字；
2. 保留型号代号原样，不要改写或补全型号；
3. 不得引入上下文里没有的型号或参数；
4. 若当前问题本身已能独立检索，原样输出。`;

export async function rewriteQuery(input: RewriteInput): Promise<RewriteResult> {
  const original = input.query.trim();
  const gate = needRewrite(original, input.history);
  if (!gate.need) return { query: original, rewritten: false, reason: gate.reason, usage: emptyUsage() };

  const ctx = recentContext(input.history);
  if (!ctx) return { query: original, rewritten: false, reason: "skipped-no-context", usage: emptyUsage() };

  const user = `最近对话：\n${ctx}\n\n当前问题：${(input.question || original).slice(0, 300)}\n待改写的检索式：${original}`;
  try {
    const res = await callLLM({
      url: `${input.baseUrl}/chat/completions`,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${input.apiKey}` },
      body: {
        model: input.model,
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: user },
        ],
        temperature: 0,
        max_tokens: 80,
        stream: false,
      },
      // 改写是配角：慢于 8s 就放弃，用原句检索，绝不拖住主流程
      timeoutMs: 8000,
      retries: 0,
      lang: "zh",
      signal: input.signal,
    });
    if (!res.ok) return { query: original, rewritten: false, reason: `llm-failed-${res.status}`, usage: emptyUsage() };

    const data = await res.json() as {
      choices?: Array<{ message?: { content?: string | null } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; prompt_cache_hit_tokens?: number; prompt_cache_miss_tokens?: number };
    };
    const raw = (data.choices?.[0]?.message?.content || "").split("\n").map((s) => s.trim()).filter(Boolean)[0] || "";
    const cleaned = raw.replace(/^["'「『`\s]+|["'」』`\s]+$/g, "").slice(0, 60);
    const u = data.usage;
    const usage: UsageInfo = u
      ? {
          prompt_tokens: Number(u.prompt_tokens || 0),
          completion_tokens: Number(u.completion_tokens || 0),
          total_tokens: Number(u.total_tokens || 0) || Number(u.prompt_tokens || 0) + Number(u.completion_tokens || 0),
          cache_hit_tokens: Number(u.prompt_cache_hit_tokens || 0),
          cache_miss_tokens: u.prompt_cache_miss_tokens != null
            ? Number(u.prompt_cache_miss_tokens)
            : Math.max(0, Number(u.prompt_tokens || 0) - Number(u.prompt_cache_hit_tokens || 0)),
          rounds: 1,
        }
      : emptyUsage();

    // 改写必须真的带来信息：太短、和原句一样、或把型号改没了，一律弃用
    const bad = !cleaned
      || cleaned.length < original.length - 2
      || (MODEL_CODE.test(original) && !MODEL_CODE.test(cleaned));
    if (bad) return { query: original, rewritten: false, reason: "kept-original", usage };
    return { query: cleaned, rewritten: cleaned !== original, reason: "rewritten", usage };
  } catch {
    // 超时、网络错误、被取消：静默退回原句，检索照常进行
    return { query: original, rewritten: false, reason: "llm-error", usage: emptyUsage() };
  }
}

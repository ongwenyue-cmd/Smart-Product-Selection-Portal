/**
 * LLM 调用闸门：进程内并发上限 + 排队 + 429/5xx 指数退避重试。
 *
 * 为什么需要：
 * - 一次问答最多 6 轮串行调用模型，多人同时提问会瞬间打出十几个请求，
 *   直接触发上游速率限制（429），用户看到的是一次失败。
 * - 限流后排队等待，比直接失败体验更好；等待超时才明确报错。
 *
 * 注意：状态在进程内存，仅在单进程部署下有效（本项目就是单进程运行）；
 * 若将来上多实例，需要换成共享队列或每实例独立限流。
 */

const MAX_CONCURRENT = Math.max(1, Number(process.env.LLM_MAX_CONCURRENT || 4));
/** 排队最长等待，超时则友好报错，避免请求无限挂着 */
const QUEUE_TIMEOUT_MS = Math.max(5000, Number(process.env.LLM_QUEUE_TIMEOUT_MS || 120000));

let active = 0;
const waiters: Array<{
  resolve: () => void;
  timer: NodeJS.Timeout;
}> = [];

/** 当前排队与在跑数量，便于排查（不对外暴露敏感信息） */
export function llmGateStats() {
  return { active, queued: waiters.length, maxConcurrent: MAX_CONCURRENT };
}

function abortError(lang: "zh" | "en"): Error {
  const err = new Error(lang === "en" ? "Request cancelled" : "请求已取消");
  err.name = "AbortError";
  return err;
}

/** 合并「单次超时」与「调用方中止信号」：任一触发即中止 */
function combineSignals(signals: Array<AbortSignal | undefined>): AbortSignal {
  const list = signals.filter((s): s is AbortSignal => !!s);
  const anyFn = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (list.length > 1 && anyFn) return anyFn(list);
  if (list.length === 1) return list[0];
  return new AbortController().signal;
}

function acquire(lang: "zh" | "en", signal?: AbortSignal): Promise<() => void> {
  const release = () => {
    active = Math.max(0, active - 1);
    const next = waiters.shift();
    if (next) {
      clearTimeout(next.timer);
      active++;
      next.resolve();
    }
  };

  // 调用方已经放弃（用户关页/断网）：不必再占队位
  if (signal?.aborted) return Promise.reject(abortError(lang));

  if (active < MAX_CONCURRENT) {
    active++;
    return Promise.resolve(release);
  }

  return new Promise<() => void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      const i = waiters.findIndex((w) => w.timer === timer);
      if (i >= 0) waiters.splice(i, 1);
      reject(abortError(lang));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      const i = waiters.findIndex((w) => w.timer === timer);
      if (i >= 0) waiters.splice(i, 1);
      reject(new Error(
        lang === "en"
          ? "Too many concurrent requests right now. Please try again in a moment."
          : "当前并发请求过多，模型排队超时，请稍后重试。"
      ));
    }, QUEUE_TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    waiters.push({
      resolve: () => { signal?.removeEventListener("abort", onAbort); resolve(release); },
      timer,
    });
  });
}

export interface LLMCallOptions {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  /** 单次尝试超时，默认 60s */
  timeoutMs?: number;
  /** 429 / 5xx 的重试次数（不含首次），默认 2 */
  retries?: number;
  lang?: "zh" | "en";
  /** 外部中止信号：用户关闭页面/断开连接时立即停止，避免白烧 token */
  signal?: AbortSignal;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

/** 是否「等太久没回」类错误：undici 抛 DOMException(TimeoutError)，Node 网络层可能包一层 cause */
function isTimeout(e: unknown): boolean {
  const err = e as { name?: string; message?: string; cause?: { name?: string; message?: string } };
  const name = `${err?.name || ""} ${err?.cause?.name || ""}`;
  const msg = `${err?.message || ""} ${err?.cause?.message || ""}`;
  return /TimeoutError/i.test(name) || /aborted due to timeout|timed? ?out/i.test(msg);
}

/** 读取上游给的 Retry-After（秒数或 HTTP 日期），拿不到就返回 0 */
function retryAfterMs(res: Response): number {
  const raw = res.headers.get("retry-after");
  if (!raw) return 0;
  const sec = Number(raw);
  if (Number.isFinite(sec) && sec > 0) return Math.min(sec * 1000, 30000);
  const when = Date.parse(raw);
  if (!Number.isNaN(when)) return Math.min(Math.max(0, when - Date.now()), 30000);
  return 0;
}

/**
 * 在并发闸门内发起一次模型调用，遇到限流/临时故障自动重试。
 * 成功（2xx）或不可重试的失败直接返回 Response，由调用方处理。
 */
export async function callLLM(opts: LLMCallOptions): Promise<Response> {
  const { url, headers, body, timeoutMs = 120000, retries = 2, lang = "zh", signal } = opts;
  const release = await acquire(lang, signal);
  const t0 = Date.now();
  try {
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (signal?.aborted) throw abortError(lang);
      // 每次尝试独立计时：旧写法在重试时沿用同一个 timeout 信号，
      // 第二次请求只剩「剩余时间」，第一个慢请求会把重试预算一起烧掉。
      const merged = combineSignals([AbortSignal.timeout(timeoutMs), signal]);
      try {
        const res = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: merged,
        });
        if (res.ok) return res;
        // 402 = 上游账户余额不足（DeepSeek 预付费扣完）：重试没有意义，直接转成可执行的提示，
        // 否则用户会看到「HTTP 402」这种看不懂的字样，误以为是平台故障
        if (res.status === 402) {
          const detail = await res.text().catch(() => "");
          console.warn(`[llm] 402 insufficient balance: ${detail.slice(0, 200)}`);
          const err = new Error(
            lang === "en"
              ? "The model account has run out of credit. Please contact the administrator to top up."
              : "模型账户余额不足，请联系管理员充值后再试。"
          );
          err.name = "PaymentRequiredError";
          throw err;
        }
        // 401/403 = API Key 失效或被停用：重试无意义，指向运维动作而不是报“平台故障”
        if (res.status === 401 || res.status === 403) {
          const detail = await res.text().catch(() => "");
          console.warn(`[llm] ${res.status} auth failed: ${detail.slice(0, 200)}`);
          const err = new Error(
            lang === "en"
              ? "The model API key was rejected. Please contact the administrator to check the key."
              : "模型接口认证失败（API Key 无效或被停用），请联系管理员检查密钥。"
          );
          err.name = "AuthError";
          throw err;
        }
        if (!RETRYABLE.has(res.status) || attempt === retries) return res;
        // 重试前先把响应体读掉，释放连接
        const wait = retryAfterMs(res) || Math.min(1000 * 2 ** attempt + Math.round(Math.random() * 400), 8000);
        await res.text().catch(() => "");
        await sleep(wait);
      } catch (e) {
        // 余额不足 / 密钥失效都不是临时故障：重试只会白等，直接抛给调用方
        if ((e as Error).name === "PaymentRequiredError" || (e as Error).name === "AuthError") throw e;
        // 调用方主动中止（关页/断网）：不再重试，直接结束，省掉后续 token
        if (signal?.aborted) throw abortError(lang);
        // 等超时：立刻终止并让用户看到明确原因。
        // 重试只会把等待翻倍（2 次重试 = 6 分钟），而慢请求重发一次大概率还是慢。
        if (isTimeout(e)) {
          const sec = Math.round(timeoutMs / 1000);
          console.warn(`[llm] timeout attempt=${attempt + 1} elapsed=${Date.now() - t0}ms budget=${sec}s`);
          const err = new Error(
            lang === "en"
              ? `The model did not respond within ${sec}s, request aborted. Please retry.`
              : `模型 ${sec} 秒内没有返回，请求已中断。请点击重试。`
          );
          err.name = "TimeoutError";
          throw err;
        }
        // 网络错误（连接被重置等）：可重试，最后一次抛出
        lastErr = e as Error;
        if (attempt === retries) throw lastErr;
        await sleep(Math.min(1000 * 2 ** attempt + Math.round(Math.random() * 400), 8000));
      }
    }
    throw lastErr || new Error("LLM call failed");
  } finally {
    release();
  }
}

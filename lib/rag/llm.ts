import type { RetrievedChunk, RAGRequest, RAGResponse } from "./types";
import type { CatalogHit } from "./catalog";
import { callLLM } from "./llmGate";

const BASE = process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com";
const KEY = process.env.DEEPSEEK_API_KEY || "";
const MODEL = process.env.DEEPSEEK_MODEL || "deepseek-v4-flash";

export function hasLLMKey() {
  return Boolean(KEY);
}

function contextFrom(retrieved: RetrievedChunk[]): string {
  return retrieved
    .map((r, i) => `[${i + 1}] 来源：${r.document.filename} ${r.chunk.locator}${r.chunk.family ? `（型号族 ${r.chunk.family}）` : ""}\n${r.chunk.content}`)
    .join("\n\n");
}

const SYSTEM_BASE = `你是面向工业过程自动化仪表客户与工程师的智能选型助手。
共同纪律：
1. 只依据提供的知识库片段和【确定性选型结果】回答，不要编造技术参数、认证或型号、价格。
2. 技术结论要可核验；对比型号时必须读取包含「类型代码」「维度与选项」「输入信号」的实质规则片段。
3. 不要输出"根据片段"之类的机械措辞，直接给结论。回答用简体中文。`;

/** 客户模式 · 型号对比 */
const SYSTEM_CUSTOMER_COMPARE = `
【客户模式 · 对比规范】面对非技术背景客户，按三段输出，不要堆参数：
1. 开头一句话直接给结论：点明两者主要区别，不要先摆表格。
2. 精简 Markdown 表格只列：功能、输入信号、输出信号、输入/输出方式、典型应用、面价。文字通俗简短；面价只在片段明确给出时填写，否则写"资料未提供"。正文不写 [编号] 出处。
3. 表格后写一句"总结："——说清各自是什么、能否互换、怎么选。`;

/** 客户模式 · 选型推荐（对齐客服回答风格） */
const SYSTEM_CUSTOMER_SELECTION = `
【客户模式 · 选型推荐规范】严格按四段输出：
1. 开头一句话结论："根据产品选型手册，符合「用户原话需求」的型号为 ${"${primary}"}（${"${desc}"}）。"
2. "具体选型代码为：${"${primary}"}"，随后用项目符号逐项解释代码，直接采用【确定性选型结果】中列出的代码含义，不要自行改写。
3. "补充说明：" 用项目符号列 2-3 条订货、量程、接线或扩展通道注意事项；只从知识库片段中已有的信息提取，片段没有的条不要写，不要编造型号或价格。
4. "面价：" 片段明确给出价格就填；否则写"资料中未提供具体面价，可提供完整选型代码后向销售确认"。
禁止：不要输出对比表；不要写 [编号] 出处；不要说"知识库没有"或"无法回答"；不得推翻【确定性选型结果】中的型号。`;

/** 客户模式 · 技术问答 */
const SYSTEM_CUSTOMER_QA = `
【客户模式 · 问答规范】先用一句话给直接结论，再用不超过 3 条要点补充说明；正文不写 [编号] 出处；片段没有依据时明确说明。`;

/** 工程师模式 · 全面可核验 */
const SYSTEM_ENGINEER = `
【工程师模式 · 输出规范】面向技术工程师，详尽可核验：
1. 用 Markdown 表格列出相关技术参数，覆盖产品名称/功能定位/输入信号/输出信号/通道配置/工作电源/允许引线电阻/采样激励电流/冷端补偿/误差@25℃/温漂/响应时间/绝缘/认证/安装等，只填片段中有的项，缺的写"资料未载"。
2. 每条技术结论后用 [编号] 标注来源片段。
3. 表格后给出"关键差异"或"选型结论"分点；不要解释检索过程。`;

/** 工程师模式 · 选型推荐 */
const SYSTEM_ENGINEER_SELECTION = `
【工程师模式 · 选型推荐规范】
1. 先给出推荐型号与备选型号（如有），列出每条需求的匹配依据和选型代码逐位含义。
2. 再用 Markdown 表格列完整参数（输入/输出/通道/供电/精度/温漂/响应/绝缘/安装），只填片段中有的项，缺的写"资料未载"，每条后标 [编号]。
3. 结尾给出订货确认项（量程、接线制式、供电、扩展通道）。不得推翻【确定性选型结果】。`;

function catalogBlock(hit: CatalogHit): string {
  return [
    "【确定性选型结果 · 本地 Agent 从结构化选型表命中，必须采用】",
    `推荐型号：${hit.primary}${hit.alternate ? `（非危险场所）；危险场所备选：${hit.alternate}` : ""}`,
    `产品描述：${hit.desc}`,
    `匹配依据：${hit.reason.join("；")}`,
    `选型代码逐位含义：${hit.codeMap.join(" / ")}`,
    `数据来源：${hit.source}`,
    "注意：这是结构化选型表的确定性结论，不得回答『知识库没有』或改成其他型号。",
  ].join("\n");
}

export async function answer(req: RAGRequest, retrieved: RetrievedChunk[], catalogHit?: CatalogHit | null): Promise<RAGResponse> {
  const started = Date.now();
  const intent = req.intentHint || detectIntent(req.question);
  const ctx = contextFrom(retrieved);

  if (!KEY) {
    return {
      answer: "服务端尚未配置 DeepSeek API Key。请在 portal/.env.local 填入 DEEPSEEK_API_KEY 后重启预览服务。",
      retrieved,
      intent,
      meta: { provider: "none", model: MODEL, status: "error", latency_ms: Date.now() - started, fallback: "missing-key" },
    };
  }

  const instruction =
    intent === "selection"
      ? catalogHit
        ? (req.mode === "engineer" ? SYSTEM_ENGINEER_SELECTION : SYSTEM_CUSTOMER_SELECTION)
          .replace(/\$\{primary\}/g, catalogHit.primary).replace(/\$\{desc\}/g, catalogHit.desc)
        : (req.mode === "engineer" ? SYSTEM_ENGINEER : SYSTEM_CUSTOMER_QA)
      : req.mode === "engineer"
        ? SYSTEM_ENGINEER
        : intent === "compare" ? SYSTEM_CUSTOMER_COMPARE : SYSTEM_CUSTOMER_QA;

  const citeRule = req.mode === "engineer"
    ? "\n【出处标注】每条技术结论后用 [编号] 标注来源片段编号，回答末尾列一行“出处：”，逐条给出文件名与页码。"
    : "\n【出处纪律】正文不得出现 [编号]，不得写“根据《××手册》第X页”“某文档V2.02”“出处”等来源信息，也不要列出处清单；只给结论与要点。";
  const intentLead = {
    compare: "\n【本次任务】比较两个型号的差异，按上面的模式规范输出。",
    selection: "\n【本次任务】根据用户给出的信号、通道与场景需求推荐型号，按上面的模式规范输出。",
    qa: "\n【本次任务】回答技术问题，按上面的模式规范输出。",
  }[intent];

  try {
    const res = await callLLM({
      url: `${BASE}/chat/completions`,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
      body: {
        model: MODEL,
        messages: [
          { role: "system", content: SYSTEM_BASE + instruction + citeRule + intentLead },
          {
            role: "user",
            content: `知识库片段：\n${ctx || "（无相关片段）"}\n\n${catalogHit ? catalogBlock(catalogHit) + "\n\n" : ""}问题：${req.question}`,
          },
        ],
        temperature: 0.2,
        stream: false,
      },
      timeoutMs: 45000,
      retries: 2,
    });
    if (!res.ok) throw new Error(`DeepSeek HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json() as { choices: Array<{ message: { content: string } }> };
    const answer = data.choices?.[0]?.message?.content?.trim() || "模型未返回内容。";
    return {
      answer,
      retrieved,
      intent,
      meta: { provider: "deepseek", model: MODEL, status: answer ? "done" : "empty", latency_ms: Date.now() - started },
    };
  } catch (e) {
    return {
      answer: `模型调用失败：${(e as Error).message}。请检查 Key 与网络。`,
      retrieved,
      intent,
      meta: { provider: "deepseek", model: MODEL, status: "error", latency_ms: Date.now() - started, fallback: "llm-error" },
    };
  }
}

/** 意图识别：短句选型需求不能因为字数少被误判为技术问答 */
export function detectIntent(q: string): "compare" | "selection" | "qa" {
  const hasModel = /[A-Z]{1,3}\d?-[A-Z0-9]{2,}/i.test(q);
  if (/区别|对比|比较|不同|VS|vs|哪个更适合|一样吗/.test(q) && (hasModel || /两者|二者/.test(q))) return "compare";
  const askModel = /什么型号|哪个型号|什么产品|用什么|推荐.{0,6}型号|选型|选哪|配什么|用哪/.test(q);
  const domain = /变送器|转换器|控制器|隔离器|保护器|温度|Pt100|热电阻|热电偶|RTD/i.test(q);
  const spec = /Pt100|热电阻|热电偶|RTD|\bTC\b|4\s*[~～\-]\s*20\s*mA|一入一出|一进一出|一入二出|二入二出|24V|HART|SIL\s*3/i.test(q);
  if (askModel && (domain || spec)) return "selection";
  if ([askModel, domain, spec].filter(Boolean).length >= 3) return "selection";
  return "qa";
}

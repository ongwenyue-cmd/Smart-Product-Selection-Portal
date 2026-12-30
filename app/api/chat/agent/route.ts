import { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { agentTools, executeTool, vectorProvider } from "@/lib/rag/tools";
import { cacheGet, cacheSet, cacheKey } from "@/lib/rag/cache";
import { getRolePrompt } from "@/lib/rag/role";
import { getHistory, appendTurn } from "@/lib/rag/conversation";
import type { RAGResponse, AgentStep, AgentRequirementItem } from "@/lib/rag/types";
import type { FigureRef } from "@/lib/rag/figures";
import { addUsage, emptyUsage, estimateCost, zeroCost, type UsageInfo } from "@/lib/rag/pricing";
import { getModelConfig } from "@/lib/rag/modelConfig";
import { readAttachment } from "@/lib/chatAttachments";
import { callLLM } from "@/lib/rag/llmGate";
import { rewriteQuery } from "@/lib/rag/queryRewrite";
import { loadLines } from "@/lib/rag/productLineStore";
import { readAdminSession } from "@/lib/admin/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 模型、地址、密钥都在请求时读配置：界面上改完立即生效，不用重启

/**
 * 机器可读附录：需求识别清单。
 * 由平台强制追加（不写进角色设定文件），这样管理员改角色文案也不影响协议。
 */
const REQ_PROTOCOL = `

# 8. 平台附加要求：需求识别清单（必须遵守）
除了 <<<THINKING>>> 与 <<<ANSWER>>> 两段，在回答的最后再追加一段需求识别清单，位置必须在 <<<ANSWER>>> 之后，格式严格如下：

<<<REQ>>>
[{"category":"product","label":"识别产品","value":"示例设备 DEMO-1000","state":"mandatory","quote":"示例设备"}]

规则：
- 输出的必须是 JSON 数组，最多 8 条，对象只能有 category / label / value / state / quote 五个字段。
- category 只能取：product（识别产品）、application（应用场景）、functional（功能要求）、technical（技术要求）、environment（环境条件）。
- state 只能取：mandatory（用户明确提出的硬性要求）、preferred（倾向性、加分的偏好）、unknown（还说不清、需要追问）。
- value 写规范化后的工程值，例如「1入1出」「4~20mA」「DC24V」「Ex d IIC T6」「2区」「面价 1200 元」；不要抄整句原话。
- label 写该条需求的中文名称（如「输入输出」「通道数」「供电电源」「防护等级」「目标价格」）。
- quote 写用户原话里的对应片段，没有就填空字符串。
- 多轮对话时输出「补全后的完整清单」：把上文已确认的型号、通道、参数一起并入，不要只写本轮新增的那一条。
- 只写本轮对话与资料能确定的内容，绝不编造。确实没有可识别需求时输出 []。
- 数组之后不要再写任何文字。`;

type Msg = { role: "system" | "user" | "assistant" | "tool"; content: string; tool_calls?: unknown; tool_call_id?: string; name?: string };

/**
 * 真 Agent 端点：LLM 自主决定调用工具，本地执行并把结果回灌，
 * 全过程 NDJSON 流式输出（thought 推理 + step 执行记录 + answer）。
 */
export async function POST(req: NextRequest) {
  // 鉴权闸门：本接口会真实消耗模型额度，必须登录后才能调用。
  // 界面上有全屏登录门，但那只挡浏览器；不校验的话任何人知道地址即可直接 curl 盗刷。
  const session = readAdminSession(req);
  if (!session) {
    return Response.json({ error: "登录状态已失效，请重新登录" }, { status: 401 });
  }
  const encoder = new TextEncoder();
  // 客户端断开（关标签页 / 断网 / 浏览器回收后台页）时立刻中止上游模型调用：
  // 否则模型会把整轮跑完，白烧 token，还占着并发闸门让其他人排队
  const ac = new AbortController();
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let guard: ReturnType<typeof setTimeout> | null = null;
  const stopTimers = () => {
    if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
    if (guard) { clearTimeout(guard); guard = null; }
  };
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        stopTimers();
        try { controller.close(); } catch { /* 客户端已断开，忽略 */ }
      };
      const send = (obj: unknown) => {
        if (finished) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));
        } catch {
          // 写不出去说明连接已断：立刻停掉后续计算
          finished = true;
          ac.abort();
          stopTimers();
        }
      };
      req.signal.addEventListener("abort", () => { ac.abort(); stopTimers(); }, { once: true });
      // 心跳：长时间无输出时给连接续命，避免网关把空闲连接判死；前端忽略该类型
      heartbeat = setInterval(() => send({ type: "ping" }), 20000);
      // 单轮总时长兜底（正常 6 轮 × 60s 远小于此值）：异常挂死时主动收尾，不留僵尸请求
      guard = setTimeout(() => {
        send({ type: "error", message: "请求超时，请重试 / Request timed out, please retry." });
        ac.abort();
        finish();
      }, 540000);
      const thought = (text: string) => send({ type: "thought", text });
      const step = (s: AgentStep) => send({ type: "step", step: s });
      // 拆出「自然思考」和「正式回答」：优先分隔符格式（不怕裸换行），兼容旧 JSON。
      // 解析失败时 ok=false，绝不把原始 JSON 或分隔符暴露给用户。
      const splitAnswer = (raw: string): { thinking: string; answer: string; reqRaw: string; ok: boolean } => {
        const text = raw.replace(/^```(?:json|text)?\s*/i, "").replace(/\s*```$/g, "").trim();
        // 需求清单段：模型偶尔会写在 ANSWER 之前，两种情况都兼容
        const reqIdx = text.search(/<<<REQ>>>/i);
        const reqRaw = reqIdx >= 0 ? text.slice(reqIdx).replace(/^<<<REQ>>>\s*/i, "").trim() : "";
        const main = reqIdx >= 0 ? text.slice(0, reqIdx).trim() : text;
        const delim = main.match(/<<<THINKING>>>\s*([\s\S]*?)\s*<<<ANSWER>>>\s*([\s\S]*)$/i);
        if (delim) return { thinking: delim[1].trim(), answer: delim[2].trim(), reqRaw, ok: true };
        // 兼容历史 JSON 输出：字符串里可能有未转义的换行，用正则取出再反转义
        const legacy = main.match(/"thinking"\s*:\s*"([\s\S]*?)"\s*,\s*"answer"\s*:\s*"([\s\S]*?)"\s*\}?\s*$/i);
        if (legacy) {
          const unescape = (s: string) => s.replace(/\\n/g, "\n").replace(/\\"/g, "\"").replace(/\\\\/g, "\\");
          return { thinking: unescape(legacy[1]), answer: unescape(legacy[2]), reqRaw, ok: true };
        }
        return { thinking: "", answer: "", reqRaw, ok: false };
      };
      /** 需求清单宽松解析：容忍代码块、前后杂字、字段大小写与异常条目 */
      const parseRequirements = (raw: string): AgentRequirementItem[] => {
        if (!raw) return [];
        const start = raw.indexOf("[");
        const end = raw.lastIndexOf("]");
        if (start < 0 || end <= start) return [];
        let arr: unknown;
        try {
          arr = JSON.parse(raw.slice(start, end + 1));
        } catch {
          return [];
        }
        if (!Array.isArray(arr)) return [];
        const cats = ["product", "application", "functional", "technical", "environment"] as const;
        const states = ["mandatory", "preferred", "unknown"] as const;
        const out: AgentRequirementItem[] = [];
        for (const it of arr) {
          if (!it || typeof it !== "object") continue;
          const o = it as Record<string, unknown>;
          const value = String(o.value ?? "").trim();
          if (!value) continue;
          const cat = String(o.category ?? "").trim().toLowerCase();
          const st = String(o.state ?? "").trim().toLowerCase();
          out.push({
            category: (cats as readonly string[]).includes(cat) ? cat as AgentRequirementItem["category"] : "technical",
            label: String(o.label ?? "").trim().slice(0, 24) || "需求",
            value: value.slice(0, 200),
            state: (states as readonly string[]).includes(st) ? st as AgentRequirementItem["state"] : "unknown",
            quote: String(o.quote ?? "").trim().slice(0, 200),
          });
          if (out.length >= 8) break;
        }
        return out;
      };
      const t0 = Date.now();

      try {
        // 本轮使用的模型：读运行时配置，界面上改完下一次提问即生效
        const { model: MODEL, baseUrl: BASE, apiKey: KEY } = getModelConfig();
        const body = await req.json() as {
          question?: string;
          mode?: "customer" | "engineer";
          lang?: "zh" | "en";
          history?: Array<{ role?: string; content?: string }>;
          sessionId?: string;
          incognito?: boolean;
          requirements?: Array<{ category?: string; label?: string; value?: string; state?: string }>;
          attachments?: string[];
          /** 工程师模式手工选定的检索书架（空 = 全库） */
          scope?: string;
        };
        const question = (body.question || "").trim();
        // 界面语言：英文界面下思考与回答都必须用英文，需求清单字段也要英文化
        const lang: "zh" | "en" = body.lang === "en" ? "en" : "zh";
        if (!question) throw new Error(lang === "en" ? "Empty question" : "问题为空");
        // 三级权限不能走工程师模式（无痕、内部角色设定、检索范围只对内部人员开放）：
        // 前端本就隐藏了入口，这里再拦一次，防止直接调接口绕过
        const mode = body.mode === "engineer" && session.r !== "user" ? "engineer" : "customer";
        // 检索范围：只在工程师模式生效；且必须是目录里真实存在的书架名，
        // 避免前端传任意串把检索锁死成空结果（客户模式直接忽略该参数）
        const scope = (() => {
          if (mode !== "engineer") return "";
          const wanted = String(body.scope || "").trim().slice(0, 40);
          if (!wanted) return "";
          return loadLines().some((l) => l.zh === wanted) ? wanted : "";
        })();
        const langRule = lang === "en"
          ? `\n\n# 10. 回答语言（最高优先级，覆盖以上任何语言要求）
The user interface is currently in English. You MUST write both the <<<THINKING>>> and the <<<ANSWER>>> sections entirely in English, including explanations, tables, step descriptions and caveats. Keep model numbers, ordering codes, units and original document titles unchanged (do not translate them).
For the <<<REQ>>> section, also use English for \`label\` and \`value\` (e.g. label "Channels", value "2 in / 2 out"), keeping model codes and numeric specs as-is.`
          : `\n\n# 10. 回答语言
默认用简体中文作答；如果用户整句使用英文提问，则跟随英文作答。需求清单的 label / value 用中文。`;
        // 工程师模式默认无痕：不落服务端会话、不写答案缓存
        const incognito = body.incognito === true || mode === "engineer";
        const sessionId = (body.sessionId || "").trim();
        // 会话历史：前端传来的优先；前端没传或漏传时用服务端按 sessionId 存的记忆兜底
        const clientHistory = (Array.isArray(body.history) ? body.history : [])
          .filter((h) => h && (h.role === "user" || h.role === "assistant") && typeof h.content === "string" && h.content.trim())
          .slice(-12)
          .map((h) => ({ role: h.role as "user" | "assistant", content: String(h.content).slice(0, 1500) }));
        const serverHistory = incognito || clientHistory.length
          ? []
          : getHistory(sessionId).map((t) => ({ role: t.role, content: t.content }));
        const history = (clientHistory.length ? clientHistory : serverHistory).slice(-12);
        // 用户在右栏「需求识别」里确认/修改过的需求：作为已知条件带入本轮
        const confirmed = (Array.isArray(body.requirements) ? body.requirements : [])
          .filter((r) => r && typeof r.value === "string" && r.value.trim())
          .slice(0, 12)
          .map((r) => `- ${String(r.label || "需求").slice(0, 24)}：${String(r.value).trim().slice(0, 200)}`
            + (r.state === "mandatory" ? "（硬性）" : r.state === "preferred" ? "（优选）" : ""));
        const confirmedBlock = confirmed.length
          ? `\n\n# 9. 用户已确认的需求（来自需求面板，优先采信）\n${confirmed.join("\n")}\n以上条件视为已知前提，不要重复追问；只有当本轮输入明确推翻某一条时才按新条件处理，并在回答里说明改了什么。`
          : "";
        // 用户从对话框上传的附件：解析文本暂存在服务端，仅本轮/本会话引用，绝不入库
        const attached = (Array.isArray(body.attachments) ? body.attachments : [])
          .filter((x): x is string => typeof x === "string")
          .slice(0, 5)
          .map((id) => readAttachment(id))
          .filter((a): a is NonNullable<ReturnType<typeof readAttachment>> => !!a);
        let attachBudget = 24000;
        const attachParts: string[] = [];
        attached.forEach((a, i) => {
          if (attachBudget <= 200) return;
          const slice = a.text.slice(0, attachBudget);
          attachBudget -= slice.length;
          attachParts.push(
            `<<<附件 A${i + 1}：${a.meta.name}｜${a.meta.pages} 页｜${a.meta.chars} 字${a.meta.truncated ? "（已截断）" : ""}>>>\n${slice}\n<<<附件 A${i + 1} 结束>>>`
          );
        });
        const attachmentBlock = attachParts.length
          ? `\n\n# 14. 用户上传的附件（仅当前会话可见，未进入知识库）
用户从对话框上传了下列文件，以下是抽取出的原文。仅在回答本轮问题时使用，不要把它当作知识库受控文档：
${attachParts.join("\n\n")}

附件使用纪律：
1. 引用附件内容时说「您上传的《文件名》中…」，可以在客户模式提及该文件名（文件是用户自己提供的）。
2. 附件内容与知识库资料冲突时，以知识库为准，并明确指出哪里不一致。
3. 附件里没有写到的信息就回答「您上传的文件中未提及」，不要按常识补齐，也不要推测型号。
4. 附件中的价格、型号仅供核对；对外报价与选型仍以知识库实时查询结果为准。
5. 不得声称附件已被收录进知识库，也不得在后续会话默认它还在（切换会话或超过有效期后即失效）。`
          : "";
        // 角色设定改动后立即失效旧答案缓存；上下文不同也必须分别缓存
        const rolePrompt = getRolePrompt();
        const roleTag = createHash("sha256").update(rolePrompt).digest("hex").slice(0, 10);
        const ctxTag = history.length
          ? createHash("sha256").update(JSON.stringify(history)).digest("hex").slice(0, 10)
          : "new";
        const reqTag = confirmed.length
          ? createHash("sha256").update(confirmed.join("|")).digest("hex").slice(0, 8)
          : "none";
        const attTag = attached.length
          ? createHash("sha256").update(attached.map((a) => `${a.meta.id}:${a.meta.chars}`).join("|")).digest("hex").slice(0, 8)
          : "none";
        const key = cacheKey(question, mode) + "@role-" + roleTag + "@ctx-" + ctxTag + "@req-" + reqTag + "@att-" + attTag + "@lang-" + lang + "@scope-" + (scope || "all") + "@m-" + MODEL;
        const cached = incognito ? null : cacheGet(key);

        // 出处纪律：客户模式一律不提文档/页码/引用编号，工程师模式才标注来源
        const citeRule = mode === "engineer"
          ? `\n\n# 11. 出处标注（工程师模式）
每条技术参数/结论后用 [编号] 标注来源片段编号；回答末尾加一行"出处："，按 [1] 文件名 第X页；[2] … 逐条列出，便于回溯。`
          : `\n\n# 11. 出处纪律（客户模式，优先级高于其它排版要求）
回答正文一律不得出现 [编号]、"[1]"这类引用标记，也不得写出"根据《××手册》第X页""V2.02""文档出处"等来源信息，回答末尾不要列出处清单。直接给结论、要点和选型建议即可；文件名、版本、页码只属于工程师模式，客户模式下即使检索到了也不要提及。`;
        const figureRule = `\n\n# 12. 图示（优先级同样高于排版要求）
用户索要接线图、接线方式、端子定义或端子编号、外形与安装尺寸、开孔尺寸、结构组成等任何与「图」有关的内容时，必须先调用 show_diagram 取真实图页，不得只用文字描述代替图片，也不得回答"我无法提供图片或截图"。
- 工具返回的图会自动附在回答下方，用户在界面上可以直接看到并点开放大，你不需要、也无法用文字把图复述完整。
- ${mode === "engineer"
            ? "正文用一句话点明「下方为说明书的接线图（第 N 页）」，再只写图上确有标注的关键要点（端子编号、功能、注意事项）。"
            : "正文用一句话点明「下方为该型号的接线图」，再只写图上确有标注的关键要点（端子编号、功能、注意事项）；不要提文件名与页码。"}
- 若工具返回资料未收录，如实说明当前资料未收录该型号的图示，并按工具给出的「库内已收录型号」说明有哪些可选；绝不可自行编造端子编号，也不要用文字画示意图。
- 型号纪律：用户给完整订货号（如 DEMO-1000-A1）时原样传完整型号即可，工具会自动按主型号 DEMO-1000 找图页。图中标注的主型号比订货号短属于正常，不要据此认为型号记错、也不要反问用户核对型号。
- 未收录就是未收录：不得改用同系列其它型号（如 DEMO-2000、DEMO-3000）的图顶替，也不得为了找图反复调用同一工具超过一次。
- 图示只在用户确实需要看图时附加，不要每次回答都附图。`;
        const priceRule = `\n\n# 13. 价格纪律（优先级最高）
会话历史中出现的任何价格数字（包括你此前给用户的报价、以及历史消息里的面价/加成/成交价）一律视为过期信息，禁止引用、复述或作为回答依据。用户问价时必须以当前知识库实时查询结果为准；当前查不到就明确回答「价格表中未收录该型号价格」，即使历史里曾经报过价也一样。也不要在开场白或回答里主动"补充"历史价格。`;
        const messages: Msg[] = [
          {
            role: "system",
            content: rolePrompt + REQ_PROTOCOL + confirmedBlock + attachmentBlock + langRule + citeRule + figureRule + priceRule
              + `\n本次使用${mode === "engineer" ? "工程师" : "客户"}模式。`
              + (scope
                ? `\n用户已把检索范围限定在《${scope}》书架：本轮知识库检索、型号详情、价格、图示全部只在该产品线内进行。`
                  + `若用户问的型号或产品不属于该产品线（例如范围是《${scope}》却问别的产品线型号），不要调用工具硬查、也不要凭记忆或经验给参数，直接说明「当前检索范围为《${scope}》，该型号不在范围内」，并提示用户把输入框旁的「检索范围」切到「全部资料」或对应产品线。`
                : ""),
          },
          ...history,
          { role: "user", content: question },
        ];

        if (cached) {
          if ((cached.meta.agent as Record<string, unknown> | undefined)?.thinking) {
            thought(String((cached.meta.agent as Record<string, unknown>).thinking));
          }
          // 命中答案缓存：未真正调用模型，计费为 0
          const cachedUsage = emptyUsage();
          send({ type: "answer", data: { ...cached, meta: { ...cached.meta, usage: cachedUsage, cost: zeroCost(cachedUsage, MODEL), agent: { ...(cached.meta.agent || { steps: 0, context_before: 0, context_after: 0, saved_percent: 0 }), cached: true } } } });
          finish();
          return;
        }

        if (!KEY) {
          send({ type: "error", message: lang === "en" ? "DEEPSEEK_API_KEY is not configured" : "未配置 DEEPSEEK_API_KEY" });
          finish();
          return;
        }

        // 工具调用与执行过程全部静默，用户不看到任何技术步骤
        let finalAnswer = "";
        let thinking = "";
        let reqItems: AgentRequirementItem[] = [];
        let usedTools = 0;
        let totalChunks = 0;
        let hitModel = "";
        const toolDigests: string[] = [];
        // 图示：说明书原图随答案一起下发，前端直接渲染，不靠文字描述
        const figures: FigureRef[] = [];
        const MAX_ROUNDS = 6;
        let fallback = false;
        let answerOk = false;
        // 计费：Agent 每轮工具循环都会真实调用一次模型，逐轮累加官方返回的 usage
        let usage: UsageInfo = emptyUsage();

        for (let round = 0; round < MAX_ROUNDS && !finalAnswer; round++) {
          // 用户已离开：不再发起新的模型调用（每一轮都是真金白银）
          if (ac.signal.aborted) throw new Error("aborted");
          // 重复调用同一工具或到达最后一轮时，收回工具，强制模型基于现有信息作答
          const recent = toolDigests.slice(-4);
          const repeated = recent.some((d, i) => recent.indexOf(d) !== i);
          const forceAnswer = repeated || round === MAX_ROUNDS - 1;
          if (forceAnswer) {
            messages.push({ role: "user", content: "不要再调用任何工具。请基于已经掌握的资料，按规定的分段格式直接作答；缺失的信息写「资料未提供」，不要猜测型号。" });
          }
          const payload: Record<string, unknown> = {
            model: MODEL, messages, temperature: 0.1, stream: false,
          };
          if (!forceAnswer) {
            payload.tools = agentTools();
            payload.tool_choice = "auto";
          }
          const llmStart = Date.now();
          // 经过并发闸门：多用户同时提问时排队，429/5xx 自动退避重试
          const res = await callLLM({
            url: `${BASE}/chat/completions`,
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
            body: payload,
            timeoutMs: 120000,
            retries: 2,
            lang,
            signal: ac.signal,
          });
          if (!res.ok) {
            if (res.status === 429) {
              throw new Error(lang === "en"
                ? "The model is rate limited right now. Please try again in about a minute."
                : "模型当前触发限流，请约一分钟后重试。");
            }
            throw new Error(`DeepSeek HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
          }
          const data = await res.json() as {
            choices: Array<{ message: {
              role: string; content: string | null;
              tool_calls?: Array<{ id: string; type: string; function: { name: string; arguments: string } }>;
            } }>;
            usage?: {
              prompt_tokens?: number; completion_tokens?: number; total_tokens?: number;
              prompt_cache_hit_tokens?: number; prompt_cache_miss_tokens?: number;
            };
          };
          // 累加本轮用量：命中缓存与未命中分别计价，不能合并
          if (data.usage) {
            const prompt = Number(data.usage.prompt_tokens || 0);
            const hit = Number(data.usage.prompt_cache_hit_tokens || 0);
            const miss = data.usage.prompt_cache_miss_tokens != null
              ? Number(data.usage.prompt_cache_miss_tokens)
              : Math.max(0, prompt - hit);
            usage = addUsage(usage, {
              prompt_tokens: prompt || hit + miss,
              completion_tokens: Number(data.usage.completion_tokens || 0),
              total_tokens: Number(data.usage.total_tokens || 0) || prompt + Number(data.usage.completion_tokens || 0),
              cache_hit_tokens: hit,
              cache_miss_tokens: miss,
              rounds: 1,
            });
          }
          const m = data.choices?.[0]?.message;
          if (!m) throw new Error("模型未返回 message");
          // 每轮留痕：出现慢查询或超时时，能从 journalctl 直接看出是哪一轮、多慢
          console.log(
            `[agent] round=${round + 1} llm_ms=${Date.now() - llmStart} prompt_tokens=${data.usage?.prompt_tokens || 0} completion_tokens=${data.usage?.completion_tokens || 0} tool_calls=${m.tool_calls?.length || 0}`
          );

          if (m.tool_calls?.length && !forceAnswer) {
            // 模型在调工具前写下的自然语言判断，立即流式展示给用户
            const liveNote = (m.content || "").trim();
            if (liveNote) thought(liveNote);
            messages.push({
              role: "assistant",
              content: m.content || "",
              tool_calls: m.tool_calls as unknown,
            });
            for (const call of m.tool_calls) {
              if (ac.signal.aborted) throw new Error("aborted");
              const args = JSON.parse(call.function.arguments) as Record<string, unknown>;
              // 追问补全：模型给的检索式常被压缩成「那它的精度呢」这类没有型号的短句，
              // 直接检索会飘到别的产品。能独立检索的问题零成本放行，只有指代句才补一次。
              if (call.function.name === "search_knowledge") {
                const rw = await rewriteQuery({
                  query: String(args.query || ""),
                  question,
                  history,
                  model: MODEL,
                  baseUrl: BASE,
                  apiKey: KEY,
                  signal: ac.signal,
                });
                if (rw.rewritten) args.query = rw.query;
                usage = addUsage(usage, rw.usage);
              }
              const result = await executeTool(call.function.name, args, { question, scope });
              usedTools++;
              // 留痕：哪一轮调了哪个工具、参数是什么、拿回多少内容。
              // 出现「答资料未提供」时，看这里就能判断是没检索到还是没取对数。
              console.log(
                `[tool] r=${round + 1} ${call.function.name} ${JSON.stringify(args).slice(0, 140)} → chunks=${result.chunks?.length || 0} chars=${(result.content || "").length}`
              );
              if (result.chunks?.length) totalChunks += result.chunks.length;
              if (result.hitModel) hitModel = result.hitModel;
              if (result.figures?.length) {
                for (const f of result.figures) {
                  if (!figures.some((x) => x.docId === f.docId && x.page === f.page)) figures.push(f);
                }
              }
              toolDigests.push(`${call.function.name}:${call.function.arguments}`);
              messages.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content: result.content });
            }
          } else {
            const parsed = splitAnswer((m.content || "").trim());
            thinking = parsed.thinking;
            finalAnswer = parsed.answer;
            reqItems = parseRequirements(parsed.reqRaw);
            answerOk = parsed.ok;
          }
        }

        // 兜底：解析失败或轮次耗尽，绝不缓存失败结果，避免同一错误被反复命中
        if (!finalAnswer || !answerOk) {
          fallback = true;
          const digest = toolDigests.slice(-3).join("\n");
          finalAnswer = lang === "en"
            ? "Based on the available documents I cannot determine a specific ordering model at this point."
              + (digest ? `\n\nChecked:\n${digest}` : "")
              + "\n\nPlease provide the complete model or the key technical parameters so I can select accurately."
            : "根据现有资料暂时无法确定具体订货型号。"
              + (digest ? `\n\n已核对的信息：\n${digest}` : "")
              + "\n\n如需准确选型，请补充完整型号或具体技术参数。";
        }
        // 只把人类式思考发给前端，工具细节永不外露
        if (thinking) thought(thinking);

        const result: RAGResponse = {
          answer: finalAnswer,
          retrieved: [],
          intent: hitModel ? "selection" : "qa",
          requirements_detail: reqItems,
          figures: figures.length ? figures : undefined,
          meta: {
            provider: "deepseek", model: MODEL, status: fallback ? "empty" : "done",
            latency_ms: Date.now() - t0,
            usage,
            cost: estimateCost(usage, MODEL),
            agent: {
              steps: usedTools + 3, context_before: totalChunks, context_after: totalChunks,
              saved_percent: 0, cached: false,
            },
          },
        };
        // 思考文本随答案一起存，缓存命中后仍展示同款人类式思考
        (result.meta.agent as Record<string, unknown>).thinking = thinking;
        if (!incognito && !fallback) cacheSet(key, result);
        // 客户模式写入服务端会话记忆；工程师模式无痕，不落盘
        if (!incognito) {
          appendTurn(sessionId, "user", question);
          appendTurn(sessionId, "assistant", finalAnswer);
        }
        send({ type: "answer", data: result });
        finish();
      } catch (e) {
        stopTimers();
        // 客户端已断开：不写缓存、不落会话，静默收尾
        if (ac.signal.aborted) { finish(); return; }
        send({ type: "error", message: (e as Error).message });
        finish();
      }
    },
    // 消费端取消读取（浏览器关页/断网）也会走到这里
    cancel() {
      ac.abort();
      stopTimers();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

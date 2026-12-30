import { loadIndex, retrieve, extractModelCodes } from "./store";
import { lineOfModel, lineOfLabel } from "./productLines";
import { embed, getProvider } from "./embedder";
import { matchModel, getModelDetail, type SelectionParams } from "./catalog";
import { lookupPrice } from "./price";
import { findFigures, figureCoverage, toFigureRef, KIND_LABEL, type FigureKind, type FigureRef } from "./figures";
import type { RetrievedChunk } from "./types";

/**
 * Agent 工具集：模型通过 DeepSeek tool_calls 自主选择调用，
 * 本地只做确定性执行，不再用正则替模型判断意图。
 */

export interface ToolResult {
  content: string;
  chunks?: RetrievedChunk[];
  hitModel?: string;
  /** 图示：服务端已从说明书中裁出对应页，随答案一起交给前端展示 */
  figures?: FigureRef[];
}

const TOOL_DEFS = [
  {
    type: "function" as const,
    function: {
      name: "lookup_selection",
      description:
        "按用户描述的产品类型、输入信号、输出信号、通道数查询结构化选型表，得到确定性型号。若表内未收录用户所问的产品系列，直接改用 search_knowledge，不要调用本工具。参数从用户原话中语义抽取，不必与原文完全一致。",
      parameters: {
        type: "object",
        properties: {
          category: { type: "string", description: "产品类别，如 变送器 / 控制器 / 采集器 / 保护器" },
          input: { type: "string", description: "输入信号，如 K型热电偶、Pt100热电阻、4-20mA电流、干接点" },
          output: { type: "string", description: "输出信号，如 4-20mA、继电器" },
          channels: { type: "string", description: "通道配置，如 1入1出、1入2出、2入2出" },
          features: { type: "string", description: "附加要求，如 HART、SIL3、带LCD、24V供电" },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "search_knowledge",
      description:
        "检索产品知识库（选型手册、说明书、技术资料），返回相关片段及来源。核对技术参数、认证、订货说明、型号差异时必须调用。",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "检索关键词，尽量具体，可用型号代号" },
          model: { type: "string", description: "可选，限定型号代号如 DEMO-1000" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "show_diagram",
      description:
        "从知识库说明书中取出真实图页（接线图 / 外形安装尺寸图 / 结构组成图）直接展示给用户。用户索要接线图、接线方式、端子定义、端子编号、外形尺寸、安装开孔、结构组成等任何图示类内容时必须调用本工具，禁止只用文字描述代替图片，也禁止回答「无法提供图片」。工具会把该页原图附加到回答中，用户可直接查看与放大。",
      parameters: {
        type: "object",
        properties: {
          model: { type: "string", description: "产品型号或名称，如 DEMO-1000-A1。用户给完整订货号时原样传入即可——工具会自动剥掉 -A1 这类订货后缀、按主型号去找图页，不需要你先改写型号" },
          kind: {
            type: "string",
            description: "图示类型：wiring（接线图，默认）/ dimension（外形与安装尺寸）/ structure（结构组成）",
            enum: ["wiring", "dimension", "structure"],
          },
          keywords: { type: "string", description: "可选，页面上可能出现的词，如「接线端子」「电缆连接」「后盖」" },
        },
        required: ["model"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "lookup_price",
      description:
        "按完整型号从价格表精确查询面价。用户问「多少钱/价格/报价/面价」或给出明确型号要查价时必须调用此工具，禁止靠技术文档或经验推断价格。同一型号按通道数有不同价格时，必须传 channels 参数区分；若用户未说明通道且价格不唯一，工具会返回全部选项，需追问用户后再查。",
      parameters: {
        type: "object",
        properties: {
          model: { type: "string", description: "完整型号，如 DEMO-1000-A1、DEMO-2000" },
          channels: { type: "string", description: "通道配置，如 1入1出、二入二出、2入2出。用户提到通道时必须传" },
        },
        required: ["model"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "get_model_detail",
      description: "查询指定型号在结构化选型表中的完整条目：描述、输入输出、别名、代码逐位含义。核对代码时必须调用。",
      parameters: {
        type: "object",
        properties: {
          model: { type: "string", description: "完整型号，如 DEMO-1000-A1" },
        },
        required: ["model"],
      },
    },
  },
];

export function agentTools() {
  return TOOL_DEFS;
}

const norm = (s: unknown) => String(s || "").trim();

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  context?: { question?: string; scope?: string }
): Promise<ToolResult> {
  // 检索范围闸门：范围内过滤只做在知识库检索里，型号详情 / 价格 / 图示 / 选型表都走结构化数据，
  // 不拦的话会出现「范围选 A 线、照样答 B 线型号参数」。这里按型号前缀或类别名判归属。
  const scopeName = norm(context?.scope);
  if (scopeName) {
    const askedModel = norm(args.model);
    const askedCat = norm(args.category);
    // 少判（判不出就不拦）优于错判，避免误伤新系列
    const owner = lineOfModel(askedModel) || lineOfLabel(askedCat) || lineOfLabel(askedModel);
    if (owner && owner !== scopeName) {
      const what = askedModel || askedCat;
      return {
        content:
          `【检索范围冲突】当前检索范围限定在《${scopeName}》书架，而 ${what} 属于「${owner}」产品线。`
          + `本工具不返回该型号的数据，也不要换其他工具绕过这个限制。`
          + `请如实告知用户：当前范围是《${scopeName}》，${what} 不在所选范围内，因此查不到它的参数；`
          + `如需查询，请把输入框旁的「检索范围」切到「全部资料」或「${owner}」。`,
      };
    }
  }

  if (name === "lookup_selection") {
    const p: SelectionParams = {
      category: norm(args.category),
      input: norm(args.input),
      output: norm(args.output),
      channels: norm(args.channels),
      features: norm(args.features).split(/[,，、\s]+/).filter(Boolean),
      evidence: [],
    };
    const hit = matchModel(p);
    if (!hit) {
      return { content: `结构化选型表未命中：${JSON.stringify(p)}。不要再次查表或猜测完整订货型号；请改用 search_knowledge 检索技术资料，基于检索到的内容回答，缺失信息写「资料未提供」。`, hitModel: undefined };
    }
    return {
      content: [
        `命中型号：${hit.primary}${hit.alternate ? `；备选：${hit.alternate}` : ""}`,
        `产品描述：${hit.desc}`,
        `匹配依据：${hit.reason.join("；")}`,
        `代码逐位含义：${hit.codeMap.join(" / ")}`,
        `来源：${hit.source}`,
      ].join("\n"),
      hitModel: hit.primary,
    };
  }

  if (name === "lookup_price") {
    const model = norm(args.model);
    const hit = lookupPrice(model, norm(args.channels));
    if (hit.needsChannel && hit.options?.length) {
      return {
        content: [
          `型号 ${model} 在价格表中按通道配置有多个价格，尚未确定用户要哪一种：`,
          ...hit.options.map((o) => `  - ${o.io || "未标注通道"}：${o.price} 元`),
          `禁止自行选定其中一条作为最终价格。请结合用户已说的通道配置传入 channels 再查；若用户确实没说，就追问用户确认通道。`,
        ].join("\n"),
      };
    }
    if (hit.found && hit.entry) {
      const e = hit.entry;
      return {
        content: [
          `型号：${e.model}${hit.normalized ? `（用户所给 ${model} 按 ${hit.normalized} 匹配）` : ""}`,
          `${e.priceLabel}：${e.price} 元`,
          `说明：${e.desc || "资料未载"}`,
          `输入输出：${e.io || "资料未载"}`,
          `来源：${e.file} · ${e.sheet}`,
          `注意：这是价格表中的${e.priceLabel}，不得换算、估算或加减任何其他费用。`,
        ].join("\n"),
        hitModel: e.model,
      };
    }
    const baseHint = hit.normalized && hit.normalized !== model
      ? `\n价格表中登记的是主型号 ${hit.normalized}（按通道分档）。完整的订货后缀 ${model} 未单独登记，不必否定该型号；用户补充通道后，请用 model=${hit.normalized}、channels=用户说的通道 重新调用本工具取价，不要用 ${model} 反复查。`
      : "";
    return {
      content: `价格表中未找到型号 ${model} 的独立价格条目${hit.candidates?.length ? `；相近型号：${hit.candidates.join("、")}（仅供参考，不可当作该型号价格）` : ""}。${baseHint}\n若无法按主型号+通道取价，才如实告知用户未找到，不得推测。`,
    };
  }

  if (name === "get_model_detail") {
    const detail = getModelDetail(norm(args.model));
    return {
      content: detail.found
        ? [
            `型号：${(detail as { model: string }).model}`,
            `描述：${(detail as { desc?: string }).desc || ""}`,
            `输入：${(detail as { input?: string }).input || "资料未载"}`,
            `输出：${(detail as { output?: string }).output || "资料未载"}`,
            `通道：${(detail as { ch?: string }).ch || "资料未载"}`,
            `代码：${(detail as { codeMap?: string[] }).codeMap?.join(" / ") || "资料未载"}`,
          ].join("\n")
        : `型号 ${norm(args.model)} 不在结构化表中，请用 search_knowledge 核对。`,
    };
  }

  if (name === "search_knowledge") {
    const index = loadIndex();
    if (!index.chunks.length) return { content: "知识库为空，请先上传资料。", chunks: [] };
    let q = norm(args.query);
    // 用户原话里有完整型号、而模型自己写的检索式把型号省了（只留「供电 精度」）时，
    // 带型号的那段会被同品类片段挤出候选，模型只能答「资料未提供」。把型号补回检索式。
    const asked = extractModelCodes(context?.question || "");
    const missing = asked.filter((c) => !q.toUpperCase().includes(c));
    if (missing.length) q = `${missing.join(" ")} ${q}`.trim();
    const model = norm(args.model);
    // kind="query"：bge 这类模型检索式要加指令前缀，入库片段不加
    const [vec] = await embed([q], "query");
    if (index.embedding_dim && vec.length !== index.embedding_dim) {
      return {
        content: `向量索引维度 ${index.embedding_dim} 与当前模型 ${vec.length} 不一致，已停止检索。请在管理端重建索引后再问。`,
        chunks: [],
      };
    }
    // 工程师模式手工选定的书架（空 = 全库）；范围由用户决定，不做自动推断
    const scope = scopeName;
    const raw = retrieve(index, vec, q, 10, scope ? { line: scope } : undefined);
    const filtered = model
      ? raw.filter((r) => r.chunk.family === model || r.chunk.content.toUpperCase().includes(model.toUpperCase()))
      : raw;
    const picked = (filtered.length ? filtered : raw).slice(0, 6);
    if (!picked.length) {
      return {
        content: scope
          ? `当前检索范围限定在《${scope}》书架，该书架内未找到与「${q}」相关的片段。请如实告知用户：所选书架内没有相关资料，如需查其他产品线，可把输入框旁的「检索范围」切回「全部资料」；没有用户明确要求时，不要用其他产品线的资料代替。`
          : "未检索到相关片段。",
        chunks: [],
      };
    }
    // 范围内检索时，若最高分也只是「无关水平」，就不要硬塞 6 条别的产品线片段给模型凑答案
    if (scope && picked.length && picked[0].score < 0.28) {
      return {
        content: `（本次限定在《${scope}》书架内检索）该书架里没有与「${q}」相关的内容（最高相关度 ${picked[0].score.toFixed(2)}，属无关水平）。请如实告知用户：所选范围内查不到，可把「检索范围」切回「全部资料」；不要用其他产品线的资料代替，也不要凭经验推测。`,
        chunks: [],
      };
    }
    return {
      content: (scope ? `（本次限定在《${scope}》书架内检索）\n` : "")
        + picked.map((r, i) => `[${i + 1}] ${r.document.filename} ${r.chunk.locator}\n${r.chunk.content.slice(0, 900)}`).join("\n\n"),
      chunks: picked,
    };
  }

  if (name === "show_diagram") {
    const model = norm(args.model);
    const kindRaw = norm(args.kind);
    const kind: FigureKind =
      kindRaw === "dimension" || kindRaw === "structure" ? kindRaw : "wiring";
    const label = KIND_LABEL[kind];
    const hits = await findFigures({ model, kind, keywords: norm(args.keywords), limit: 3 });
    if (!hits.length) {
      // 未收录时给出「库里到底有哪些型号的图」，让模型如实回答，而不是换相近型号反复重试
      let coverage = "";
      try {
        const list = await figureCoverage(kind);
        const lines = list.map((c) => `- 《${c.filename}》：${c.models.join("、") || "（未识别到型号）"}`);
        if (lines.length) coverage = `\n知识库中确实收录了${label}的资料：\n${lines.join("\n")}`;
      } catch {
        /* 覆盖清单拿不到不影响主流程 */
      }
      return {
        content: `知识库现有的 PDF 说明书中未收录 ${model || "该产品"} 的${label}页。${coverage}`
          + `\n请如实告知用户「当前资料未收录该型号的${label}」，并说明库内已收录哪些型号，建议上传对应说明书后补齐；`
          + `不得用同系列相近型号的图顶替，不得凭经验口述端子编号，也不要再重复调用本工具。`,
      };
    }
    const refs = await Promise.all(hits.slice(0, 2).map((h) => toFigureRef(h)));
    const lines = refs.map((r, i) => `图 ${i + 1}：${r.title}（第 ${r.page} 页）`);
    const asked = model;
    const isRef = hits[0].isReference;
    const figModel = hits[0].model || "";
    const squashModel = (s: string) => s.toLowerCase().replace(/[\s\-_]/g, "");
    // 用户给整串订货号、图上只印主型号，这是正常现象，不是型号记错
    const suffixNote = asked && figModel && !squashModel(asked).startsWith(squashModel(figModel))
      ? `用户给的是完整订货号，图页上只印主型号，说明「图纸按主型号 ${figModel} 标注」即可，不要说资料不对。`
      : "";
    // 图页上的文字（端子编号表、图注）一并给出，模型可直接引用，不必对着一张图猜编号
    const pageText = hits[0].pageText.slice(0, 1600);
    return {
      content: [
        `已从说明书中取出并附加到回答：${lines.join("；")}。用户可在回答中直接看到原图并点开放大。`,
        suffixNote,
        isRef
          ? `注意：这张图不是该型号的原图，而是「${hits[0].model} ${hits[0].product}」的${label}。`
            + `必须在正文第一句就讲清这一点，并原样转述这句差异说明：${hits[0].caveat}`
            + `\n依据：${hits[0].evidence}`
          : `依据：${hits[0].evidence}`,
        `该页图纸上的文字内容（端子编号与功能的唯一依据，可直接引用）：`,
        pageText,
        `回答写法要求：`,
        `1) 正文一句话说明「已在下方给出第 ${refs[0].page} 页的${refs[0].title}」，不要描述图片外观；`,
        `2) 端子编号与功能以上面这段页内文字为准，逐号写清楚就是用户在核对的内容，不要臆造图上没有的内容；`,
        `3) 不得再声称无法提供图片，也不要让用户自行去查手册。`,
      ].filter(Boolean).join("\n"),
      figures: refs,
    };
  }

  return { content: `未知工具：${name}` };
}

export function vectorProvider() {
  return getProvider().provider;
}

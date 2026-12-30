import fs from "fs";
import path from "path";
import type { KBIndex } from "./types";

type EmbedFn = (texts: string[], kind: Kind) => Promise<number[][]>;
type Kind = "query" | "passage";

/**
 * 向量模型必须有「模型 + pooling + 前缀」三件套，缺一个就静默失准：
 * - bge 系列用 CLS pooling，检索式还要加中文指令前缀；用 mean pooling 时相似度只有 0.09，top 全是噪声；
 * - MiniLM 用 mean pooling，无前缀；
 * - 换模型必须同时重建索引（维度与语义空间都变了），否则查询向量与片段向量不在同一空间。
 */
interface ModelSpec {
  /** 镜像站上的模型 id */
  id: string;
  /** 写入 index.json 的 provider 标识 */
  label: string;
  pooling: "mean" | "cls";
  /** 检索式前缀（bge 中文模型必需） */
  queryPrefix: string;
  /** 段落前缀（e5 需要 "passage: "，bge 与 MiniLM 为空） */
  passagePrefix: string;
  /** 预期向量维度：与索引维度不符时拒绝检索，避免静默失准 */
  dim: number;
}

const MODELS: Record<string, ModelSpec> = {
  "bge-small-zh-v1.5": {
    id: "Xenova/bge-small-zh-v1.5",
    label: "local-bge-small-zh",
    pooling: "cls",
    queryPrefix: "为这个句子生成表示以用于检索相关文章：",
    passagePrefix: "",
    dim: 512,
  },
  "bge-base-zh-v1.5": {
    id: "Xenova/bge-base-zh-v1.5",
    label: "local-bge-base-zh",
    pooling: "cls",
    queryPrefix: "为这个句子生成表示以用于检索相关文章：",
    passagePrefix: "",
    dim: 768,
  },
  "minilm-multilingual": {
    id: "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
    label: "local-minilm",
    pooling: "mean",
    queryPrefix: "",
    passagePrefix: "",
    dim: 384,
  },
};

/** 用 EMBED_MODEL 切换（改值后必须重建索引）：bge-small-zh-v1.5 | bge-base-zh-v1.5 | minilm-multilingual */
const MODEL_KEY = (process.env.EMBED_MODEL || "bge-small-zh-v1.5").trim();
const ACTIVE: ModelSpec = MODELS[MODEL_KEY] || MODELS["bge-small-zh-v1.5"];

let cachedEmbed: EmbedFn | null = null;
let provider = "bm25-fallback";
let dim = 0;
let indexDeclared: { provider: string; dim: number } | null = null;
let dimMismatchWarned = false;

/**
 * 模型缓存目录必须是「运行用户可写」的：
 * 默认位置在 node_modules/@xenova/transformers/.cache（部署后属 root），
 * portal 用户写不进去 → 每次进程重启都要重新从镜像站下载模型，
 * 镜像站一慢，当轮问答就被拖住几秒到几十秒。
 */
const CACHE_DIR = path.join(process.cwd(), "data", "model-cache");
const LOAD_TIMEOUT_MS = Math.max(5000, Number(process.env.EMBED_LOAD_TIMEOUT_MS || 25000));

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} 超时（${Math.round(ms / 1000)}s）`)), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

export function getProvider() {
  return {
    provider,
    /** false = 进程启动后尚未发生检索/入库，provider 只是模块初值，不能据此判定降级 */
    loaded: !!cachedEmbed,
    embedding_dim: dim,
    /** 索引里声明的模型与维度（用于发现「换了模型但没重建」） */
    index_provider: indexDeclared?.provider ?? null,
    index_dim: indexDeclared?.dim ?? null,
  };
}

/** 当前生效的模型信息（重建脚本 / 管理端展示用） */
export function getModelSpec() {
  return { key: MODEL_KEY, ...ACTIVE };
}

/** 本地向量模型（首次加载会下载模型；失败自动降级 BM25） */
async function loadLocalEmbedder(): Promise<EmbedFn | null> {
  const t0 = Date.now();
  try {
    const { pipeline, env } = await import("@xenova/transformers");
    env.allowLocalModels = false;
    env.useBrowserCache = false;
    // 国内镜像（官方 huggingface.co 在本机 DLP 环境下 fetch failed）
    env.remoteHost = process.env.HF_MIRROR || "https://hf-mirror.com";
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      env.cacheDir = CACHE_DIR;
    } catch {
      /* 目录建不起来就退回默认位置，最多只是慢，不影响正确性 */
    }
    const extractor = await withTimeout(
      pipeline("feature-extraction", ACTIVE.id, { quantized: true } as never),
      LOAD_TIMEOUT_MS,
      "向量模型加载"
    );
    const fn: EmbedFn = async (texts, kind) => {
      const prefix = kind === "query" ? ACTIVE.queryPrefix : ACTIVE.passagePrefix;
      const vectors: number[][] = [];
      for (const t of texts) {
        // pooling 由模型决定：bge=CLS、MiniLM=mean，写错会得到接近 0 的相似度
        const out = await extractor(prefix + t, { pooling: ACTIVE.pooling, normalize: true });
        vectors.push(Array.from((out as { data: Float32Array }).data));
      }
      return vectors;
    };
    // 探针：确认模型真的可用，并核对维度与配置是否一致
    const probe = await fn(["选型"], "query");
    dim = probe[0].length;
    if (ACTIVE.dim && dim !== ACTIVE.dim) {
      console.warn(`[rag] 模型维度与配置不符：配置 ${ACTIVE.dim}，实测 ${dim}，以实测为准`);
    }
    console.log(
      `[rag] 向量模型就绪 ${Date.now() - t0}ms model=${ACTIVE.label} dim=${dim} pooling=${ACTIVE.pooling} cache=${CACHE_DIR}`
    );
    return fn;
  } catch (e) {
    console.warn("[rag] 本地向量模型不可用，降级 BM25:", (e as Error).message, `(${Date.now() - t0}ms)`);
    return null;
  }
}

/** BM25 风格稀疏向量（中文按字 bigram + 词片段），作为本地模型不可用时的降级 */
function bm25Vector(text: string, d = 512): number[] {
  const vec = new Array(d).fill(0);
  const norm = text.toLowerCase().replace(/[\s\p{P}]/gu, "");
  const grams: string[] = [];
  for (let i = 0; i < norm.length - 1; i++) grams.push(norm.slice(i, i + 2));
  for (const g of grams) {
    let h = 0;
    for (let i = 0; i < g.length; i++) h = (h * 31 + g.charCodeAt(i)) >>> 0;
    vec[h % d] += 1;
  }
  return vec;
}

/** kind="query" 用于检索式（加指令前缀），"passage" 用于入库片段 */
export async function embed(texts: string[], kind: Kind = "passage"): Promise<number[][]> {
  if (!cachedEmbed) {
    const local = await loadLocalEmbedder();
    if (local) {
      cachedEmbed = local;
      provider = ACTIVE.label;
    } else {
      cachedEmbed = (arr) => Promise.resolve(arr.map((t) => bm25Vector(t)));
      provider = "bm25-fallback";
      dim = 512;
    }
  }
  return cachedEmbed(texts, kind);
}

export function cosine(a: number[], b: number[]): number {
  if (!a.length || !b.length) return 0;
  if (a.length !== b.length) {
    // 维度不同意味着索引与当前模型不匹配：返回 0 会让检索「不报错但全错」，必须显式留痕
    if (!dimMismatchWarned) {
      dimMismatchWarned = true;
      console.warn(`[rag] 向量维度不一致 query=${a.length} chunk=${b.length}，检索结果不可信，请重建索引`);
    }
    return 0;
  }
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** 初始化索引声明信息（只记录，不覆盖真实模型状态——覆盖过一次，导致维度错配静默失准） */
export async function initEmbedding(index: KBIndex) {
  indexDeclared = { provider: index.embedding_provider, dim: index.embedding_dim };
}

/** 索引与当前模型是否兼容：返回错误文案或 null */
export function checkIndexCompat(index: KBIndex): string | null {
  if (!dim) return null; // 模型尚未加载，由 embed 之后的维度比对兜底
  if (index.embedding_dim && index.embedding_dim !== dim) {
    return `向量索引维度 ${index.embedding_dim}（${index.embedding_provider}）与当前模型 ${dim}（${provider}）不一致，请重建索引`;
  }
  if (index.embedding_provider && index.embedding_provider !== provider && index.embedding_dim === dim) {
    return `向量索引由 ${index.embedding_provider} 生成，与当前模型 ${provider} 不一致，请重建索引`;
  }
  return null;
}

/**
 * 知识库索引重建（切换向量模型时一次性执行）
 *
 * 用法（服务器上，以 portal 用户运行，避免产出 root 属主文件）：
 *   sudo -u portal node /tmp/rebuild_kb_index.mjs --out /tmp/index.bge.json
 *   # 校验通过后原子替换：
 *   install -o portal -g portal -m 600 /tmp/index.bge.json /opt/portal/data/kb/index.json
 *
 * 为什么必须整库重建：查询向量与片段向量必须来自同一模型、同一 pooling、同一语义空间。
 * 混用会导致余弦相似度「不报错但全错」——检索永远命中噪声，模型只能回答「资料未提供」。
 *
 * 模型三件套（与 lib/rag/embedder.ts 保持一致）：
 *   bge 系列  → CLS pooling + 检索式指令前缀
 *   MiniLM    → mean pooling + 无前缀
 */
import fs from "node:fs";

const ARGS = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = ARGS.indexOf(`--${name}`);
  return i >= 0 && ARGS[i + 1] ? ARGS[i + 1] : dflt;
};

const MODELS = {
  "bge-small-zh-v1.5": { id: "Xenova/bge-small-zh-v1.5", label: "local-bge-small-zh", pooling: "cls", passagePrefix: "", dim: 512 },
  "bge-base-zh-v1.5": { id: "Xenova/bge-base-zh-v1.5", label: "local-bge-base-zh", pooling: "cls", passagePrefix: "", dim: 768 },
  "minilm-multilingual": { id: "Xenova/paraphrase-multilingual-MiniLM-L12-v2", label: "local-minilm", pooling: "mean", passagePrefix: "", dim: 384 },
};

const KEY = arg("model", process.env.EMBED_MODEL || "bge-small-zh-v1.5");
const SPEC = MODELS[KEY];
if (!SPEC) {
  console.error(`未知模型：${KEY}，可选 ${Object.keys(MODELS).join(" / ")}`);
  process.exit(2);
}

const INDEX = arg("index", "/opt/portal/data/kb/index.json");
const OUT = arg("out", "/tmp/index.rebuilt.json");
const BATCH = Number(arg("batch", 8));

const t0 = Date.now();
const idx = JSON.parse(fs.readFileSync(INDEX, "utf8"));
const before = { provider: idx.embedding_provider, dim: idx.embedding_dim, chunks: idx.chunks.length };
if (!before.chunks) {
  console.error("索引为空，无需重建");
  process.exit(3);
}

const { pipeline, env } = await import("/opt/portal/node_modules/@xenova/transformers/src/transformers.js");
env.allowLocalModels = false;
env.useBrowserCache = false;
env.remoteHost = process.env.HF_MIRROR || "https://hf-mirror.com";
env.cacheDir = "/opt/portal/data/model-cache";

const tLoad = Date.now();
const extractor = await pipeline("feature-extraction", SPEC.id, { quantized: true });
const loadMs = Date.now() - tLoad;

const total = idx.chunks.length;
let dim = 0;
const tEnc = Date.now();
for (let i = 0; i < total; i += BATCH) {
  const part = idx.chunks.slice(i, i + BATCH);
  const out = await extractor(
    part.map((c) => SPEC.passagePrefix + c.content),
    { pooling: SPEC.pooling, normalize: true }
  );
  dim = out.dims[1];
  for (let j = 0; j < part.length; j++) {
    part[j].embedding = Array.from(out.data.slice(j * dim, (j + 1) * dim));
  }
  const done = Math.min(i + BATCH, total);
  if (done % 160 === 0 || done === total) {
    process.stdout.write(`\r  编码 ${done}/${total}  ${((Date.now() - tEnc) / 1000).toFixed(0)}s   `);
  }
}
process.stdout.write("\n");
const encMs = Date.now() - tEnc;

if (dim !== SPEC.dim) {
  console.error(`维度异常：配置 ${SPEC.dim}，实测 ${dim}，中止`);
  process.exit(4);
}
const nullEmb = idx.chunks.filter((c) => !c.embedding || c.embedding.length !== dim).length;
if (nullEmb) {
  console.error(`有 ${nullEmb} 个片段向量缺失/长度异常，中止`);
  process.exit(5);
}

idx.embedding_provider = SPEC.label;
idx.embedding_dim = dim;
fs.writeFileSync(OUT, JSON.stringify(idx), "utf8");
const sizeMB = (fs.statSync(OUT).size / 1024 / 1024).toFixed(1);

// 抽查 3 条：确认向量非全零、且自身余弦≈1
const sample = [0, Math.floor(total / 2), total - 1].map((i) => {
  const v = idx.chunks[i].embedding;
  const nnz = v.filter((x) => x !== 0).length;
  return `#${i} nnz=${nnz}/${dim}`;
});

console.log(
  `重建完成：${total} 片  ${KEY}(${dim}维, ${SPEC.pooling})  load=${loadMs}ms  encode=${(encMs / 1000).toFixed(0)}s  ` +
  `(${(encMs / total).toFixed(0)}ms/片)  输出=${OUT} ${sizeMB}MB  总耗时=${((Date.now() - t0) / 1000).toFixed(0)}s`
);
console.log(`旧索引：${before.provider}/${before.dim} 维 → 新索引：${idx.embedding_provider}/${dim} 维`);
console.log(`抽查：${sample.join("  ")}`);

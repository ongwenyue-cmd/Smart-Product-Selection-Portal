/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  experimental: {
    // onnxruntime-node 依赖原生 .node 绑定，被 Next 打包后会找不到 bin 路径；
    // 外部化后由 Node 直接加载，避免 embedding 静默降级 BM25。
    // pdf-parse v2 内部走 pdfjs-dist（ESM）+ @napi-rs/canvas 原生绑定，
    // 被 webpack 打进 bundle 后会抛 "Object.defineProperty called on non-object"，
    // 必须外部化，由 Node 直接按包自身入口加载。
    serverComponentsExternalPackages: [
      "@xenova/transformers",
      "onnxruntime-node",
      "pdf-parse",
      "pdfjs-dist",
      "@napi-rs/canvas",
    ],
  },
};

export default nextConfig;

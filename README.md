# Smart Product Selection Portal

对话式产品选型 / 报价问答平台：基于 **Next.js 14 (App Router) + TypeScript + Zustand + RAG**。

上传选型手册、说明书、价格表后，系统用向量检索 + 关键词混合召回找到依据，再由 LLM 结合结构化选型表 / 价格表给出可核验的回答；支持客户 / 工程师两种模式、型号参数卡、图示展示、检索范围过滤与三级权限管理。

> 本仓库为**通用源码模板**：不包含任何特定公司的产品数据、知识库与价格表。`public/logo.svg` 为占位图，请自行替换。

---

## 快速开始

环境要求：Node.js ≥ 18.17（本机以 22.x 实测）；首次启动会从 HuggingFace 镜像下载本地向量模型 `Xenova/bge-small-zh-v1.5`（约 30 MB），需要联网。

```bash
git clone https://github.com/ongwenyue-cmd/Smart-Product-Selection-Portal.git
cd Smart-Product-Selection-Portal
npm ci                       # 或 npm install
cp .env.example .env.local   # 填 DEEPSEEK_API_KEY（不填也能启动，只是问答不可用）
npm run dev                  # http://localhost:3100
```

生产构建：`npm run build && npm start`（端口 3100，`/api/health` 为健康探针）。

### 首次启动与账号

首次启动会在 `data/` 下自动生成账号库、模型配置与会话密钥，无需手工建表。内置三个账号：

| 账号 | 角色 |
|---|---|
| `admin`（可用 `SUPER_ADMIN_USERNAME` 改） | 一级权限：全部功能 |
| `engineer` | 二级权限：可切模式与模型，不能编辑 |
| `user` | 三级权限：仅用户模式 |

口令优先取 `.env.local` 里的 `SUPER_ADMIN_PASSWORD` / `ENGINEER_INITIAL_PASSWORD` / `USER_INITIAL_PASSWORD`；**留空则首次启动随机生成，并写入 `data/config/initial-credentials.json`（权限 0600）**，登录前先看这个文件。上线后建议删除该文件，口令在界面「用户管理」里重置。

> 说明：`data/` 已被 `.gitignore` 忽略，不会进仓库；其中 `users.json`、`model.json` 含口令哈希与 API Key，切勿提交或外传。

## 环境变量

| 变量 | 说明 |
|---|---|
| `DEEPSEEK_API_KEY` | 默认模型的 API Key（也可在界面「LLM 管理」里配置其它 OpenAI 兼容模型） |
| `DEEPSEEK_BASE_URL` | 默认模型接口地址，默认 `https://api.deepseek.com` |
| `DEEPSEEK_MODEL` | 默认模型名 |
| `ADMIN_SESSION_SECRET` | 登录会话 Cookie 的 HMAC 签名密钥（建议 32 位以上随机串） |
| `SUPER_ADMIN_USERNAME` / `SUPER_ADMIN_PASSWORD` | 初始超级管理员账号与口令（可选） |
| `ENGINEER_INITIAL_PASSWORD` / `USER_INITIAL_PASSWORD` | 初始工程师 / 普通用户口令（可选） |
| `MODEL_ALLOWED_HOSTS` | 模型接口地址白名单（逗号分隔，支持 `*.example.com`），用于追加内置名单之外的厂商 / 私有部署 / 本地模型 |
| `HF_MIRROR` | HuggingFace 镜像地址（默认 `https://hf-mirror.com`） |
| `EMBED_MODEL` | 本地向量模型名（默认 `Xenova/bge-small-zh-v1.5`） |
| `LLM_MAX_CONCURRENT` / `LLM_QUEUE_TIMEOUT_MS` | LLM 并发上限与排队超时 |
| `NEXT_PUBLIC_MATERIAL_CODE_URL` | 可选的「料品编码查询」外部系统地址；不配置则不显示该模块 |
| `FORCE_SECURE_COOKIES` | 强制 Cookie 带 `Secure`（HTTPS 部署时开启） |

## 目录结构

```
app/                 Next.js 页面与 API 路由（/api/chat/agent 流式问答、/api/kb 知识库、/api/admin 登录等）
components/          界面组件（聊天区、左栏、知识库 / 角色 / 用户 / LLM 管理面板等）
lib/
  rag/               RAG 核心：切片、向量化、检索、工具调用、模型配置（modelConfig / baseUrlPolicy）
  admin/             会话签发、角色能力、空闲自动登出
  store.ts           前端状态（会话、模式、热度等）
  mockData.ts        示例产品 / 分类树占位数据
public/
  logo.svg           占位 logo（见下方「自定义」）
  tools/             可选：自备型号选型工具 HTML（如 selector.html，被 ToolWorkspace 以 iframe 嵌入）
scripts/             知识库索引重建脚本
data/                运行期数据（不随仓库提供，启动后自动创建）
```

## 自定义

- **Logo**：替换 `public/logo.svg`（建议宽高比约 7.5:1，顶栏按 22px 高、登录页按 32px 高渲染）。
- **产品线 / 书架**：编辑 `lib/rag/productLines.ts` 中的 `DEFAULT_LINES`、`RULES`、`MODEL_LINE_RULES`。
- **示例产品与分类树**：编辑 `lib/mockData.ts`（`DEMO-*` 均为占位示例）。
- **结构化选型表**：放置 `data/catalog/structured_knowledge_base.json`，字段结构见 `lib/rag/catalog.ts` 头部注释。
- **知识库文档**：工程师模式左栏「知识库管理」上传 PDF / DOCX / XLSX / MD 即可，索引存于 `data/kb/`。
- **价格表**：上传含「型号」「面价」列的 xlsx，查价工具按型号 + 通道配置精确匹配。
- **型号选型工具页（可选）**：在 `public/tools/selector.html` 放置自有页面，并通过 `postMessage`（`source: "model-selector"`）与主界面通信。
- **模型白名单**：内置常见厂商域名（DeepSeek / OpenAI / Azure / 通义 / 月之暗面 / 智谱 / 火山 / 硅基流动 等），在 `.env.local` 追加 `MODEL_ALLOWED_HOSTS` 即可扩展，无需改代码。

## 安全要点

- 问答、知识库管理、模型配置、余额查询等接口均需登录会话；三级权限（一级全部 / 二级不可编辑 / 三级仅用户模式）由服务端强制校验。
- 登录态：8 小时绝对有效期 + 30 分钟无活动自动退出。
- 模型接口地址受白名单约束（出网前校验，防 Key 外带）；Key 只在服务端使用，不下发浏览器。
- 模型配置、会话 Cookie 使用签名与环境变量，不落库明文口令（口令以 scrypt 哈希存储）。

## 许可

以仓库根目录 `LICENSE`（Apache License 2.0）为准。

import type { Lang, LocalizedText, MatchStatus, RequirementState } from "./types";

export const t = (text: LocalizedText, lang: Lang): string => text[lang];

/** 请求头：让服务端按界面语言返回提示文案 */
export const langHeader = (lang: Lang): Record<string, string> => ({ "x-ui-lang": lang });

export const MATCH_STATUS_LABEL: Record<MatchStatus, LocalizedText> = {
  exact_match: { zh: "精确匹配", en: "Exact match" },
  alternative: { zh: "备选方案", en: "Alternative" },
  needs_confirmation: { zh: "需确认", en: "Needs confirmation" },
};

export const STATE_LABEL: Record<RequirementState, LocalizedText> = {
  mandatory: { zh: "强制", en: "Mandatory" },
  preferred: { zh: "优选", en: "Preferred" },
  unknown: { zh: "未知", en: "Unknown" },
};

export const UI = {
  brand: { zh: "智能选型平台", en: "Smart Selection Platform" },
  products: { zh: "产品目录", en: "PRODUCTS" },
  assistant: { zh: "AI 选型助手", en: "AI ASSISTANT" },
  requirements: { zh: "需求识别", en: "REQUIREMENTS" },
  placeholder: {
    zh: "描述您的需求，我来核对参数并给出有依据的选型建议",
    en: "Describe your requirements — I will verify the parameters and give evidence-backed recommendations",
  },
  send: { zh: "发送", en: "Send" },
  suggestTitle: { zh: "试试这样描述", en: "Try describing" },
  suggestions: [
    {
      zh: "我需要一个户外使用的示例设备，供电 DC24V，RS485 通信。",
      en: "I need an outdoor sample device with DC24V supply and RS485 communication.",
    },
    {
      zh: "装在导轨上，防护等级要高一点。",
      en: "DIN-rail mounted, with higher ingress protection.",
    },
    {
      zh: "要能长期稳定运行，最好带显示。",
      en: "Long-term reliable operation, ideally with a display.",
    },
  ],
  suggestionsEngineer: [
    {
      zh: "需示例设备 DEMO-1000，DC24V 供电，RS485 / Modbus RTU，防护等级 IP65 以上，工作温度 -10~55°C。",
      en: "Sample device DEMO-1000: DC24V supply, RS485 / Modbus RTU, IP65 or better, operating -10 to 55°C.",
    },
    {
      zh: "通信接口需支持 Modbus RTU，输出 4-20mA，需提供手册版本与页码出处。",
      en: "Modbus RTU communication, 4-20mA output; provide manual version and page provenance.",
    },
    {
      zh: "DIN 导轨安装，需提供尺寸图与端子接线图。",
      en: "DIN-rail mounting; provide dimension drawing and terminal wiring diagram.",
    },
  ],
  identifiedProduct: { zh: "识别产品", en: "Identified product" },
  application: { zh: "应用场景", en: "Application" },
  functional: { zh: "功能要求", en: "Functional requirements" },
  technical: { zh: "技术要求", en: "Technical requirements" },
  environment: { zh: "环境要求", en: "Environment" },
  editable: { zh: "这里的每条需求都来自本轮的对话。点开可改规范化值，改过的条目会在下一轮作为已知条件带入。", en: "Every item comes from this conversation. Open one to edit its normalized value; edits are carried into the next turn as known conditions." },
  reqEmpty: { zh: "还没有识别结果。提一个问题后，这里会显示我从你的话里读到的需求。", en: "No requirements yet. Ask a question and the requirements read from your wording will appear here." },
  reqEdited: { zh: "已修改", en: "Edited" },
  reqSourceAgent: { zh: "本轮对话识别", en: "Extracted from this conversation" },
  reqSourceManual: { zh: "你在右栏修改", en: "Edited in this panel" },
  clarification: { zh: "需要澄清", en: "Clarification needed" },
  thinkingDone: { zh: "已完成思考", en: "Reasoning complete" },
  thinkingNow: { zh: "思考中", en: "Thinking" },
  thinkingAnalyzing: { zh: "正在分析", en: "Analyzing" },
  collapse: { zh: "收起", en: "Collapse" },
  expand: { zh: "展开", en: "Expand" },
  recommendations: { zh: "匹配产品", en: "Matched products" },
  matchReasons: { zh: "匹配理由", en: "Match reasons" },
  keySpecs: { zh: "关键参数", en: "Key specifications" },
  modelParams: { zh: "型号参数", en: "Model parameters" },
  modelNotes: { zh: "型号说明", en: "Model notes" },
  compatibility: { zh: "强制要求核对", en: "Mandatory checks" },
  limitations: { zh: "限制说明", en: "Limitations" },
  evidence: { zh: "文档依据", en: "Documentation evidence" },
  viewDetails: { zh: "查看详情", en: "View details" },
  compare: { zh: "加入对比", en: "Add to compare" },
  askEngineer: { zh: "咨询工程师", en: "Ask an engineer" },
  compared: { zh: "已加入对比", en: "In comparison" },
  comparisonPanel: { zh: "产品对比", en: "Product comparison" },
  noCompare: { zh: "选择「加入对比」后可并排查看规格差异。", en: "Select 'Add to compare' to view side-by-side differences." },
  customerMode: { zh: "用户模式", en: "User mode" },
  engineerMode: { zh: "工程师模式", en: "Engineer mode" },
  modeHintCustomer: { zh: "通俗解释与清晰结论", en: "Plain explanations and clear status" },
  modeHintEngineer: { zh: "完整规格与文档溯源", en: "Full specs and document provenance" },
  modeTipCustomer: {
    zh: "用户模式：通俗解释与清晰结论",
    en: "User mode: plain explanations and clear status",
  },
  modeTipEngineer: {
    zh: "工程师模式：完整规格与文档溯源",
    en: "Engineer mode: full specs and document provenance",
  },
  history: { zh: "会话记录", en: "History" },
  deleteSession: { zh: "删除会话", en: "Delete session" },
  deleteAllSessions: { zh: "删除所有会话", en: "Delete all sessions" },
  renameSession: { zh: "重命名", en: "Rename" },
  multiSelect: { zh: "多选", en: "Select" },
  deleteAction: { zh: "删除", en: "Delete" },
  cancelAction: { zh: "取消", en: "Cancel" },
  selectedCount: { zh: "已选", en: "Selected" },
  moreActions: { zh: "更多操作", en: "More actions" },
  newSession: { zh: "新建会话", en: "New session" },
  assistantTitle: { zh: "智能选型助手", en: "Smart Selection Assistant" },
  assistantSubtitle: {
    zh: "用一句话描述工况，我来核对参数并给出有依据的选型建议",
    en: "Describe your application in one sentence — I will verify parameters and give evidence-backed recommendations",
  },
  popular: { zh: "热门产品", en: "Popular" },
  categories: { zh: "产品分类", en: "Categories" },
  session: { zh: "会话", en: "Session" },
  disclaimer: {
    zh: "概念原型 · 参数须以受控现行文档核验",
    en: "Concept prototype · verify specs against controlled current documents",
  },
  streaming: { zh: "正在解读需求…", en: "Interpreting requirements…" },
  bannerCustomer: { zh: "用户模式 · 通俗解释与清晰结论", en: "User mode · plain explanations and clear status" },
  bannerEngineer: { zh: "工程师模式 · 完整规格与文档溯源", en: "Engineer mode · full specs and document provenance" },
  exportReport: { zh: "导出报告", en: "Export report" },
  engineerReview: { zh: "工程审查", en: "Engineering review" },
  advancedFilter: { zh: "高级筛选", en: "Advanced filters" },
  advancedFilterHint: { zh: "按工程条件细化（示意）：", en: "Refine by engineering criteria (demo):" },
  fullSpecs: { zh: "完整规格与出处", en: "Full specifications with provenance" },
  sourceCol: { zh: "出处", en: "Source" },
  // 请求状态四态（Expert §10 / Appendix A）
  statusLoading: { zh: "正在检索受控文档并核对参数…", en: "Retrieving controlled documents and checking parameters…" },
  statusEmptyTitle: { zh: "未匹配到可推荐型号", en: "No evidence-backed match" },
  statusEmptyBody: {
    zh: "这句话里没有识别到可用于核对的工程参数。为避免凭空推荐，请先补充产品类别、应用场景、供电或输出要求。",
    en: "No engineering parameters suitable for verification were found. To avoid unfounded recommendations, add product category, application, supply or output requirements first.",
  },
  statusErrorTitle: { zh: "知识库问答暂不可用", en: "Knowledge Q&A unavailable" },
  statusErrorBody: {
    zh: "知识库检索或模型服务未响应。请重试；本平台不会用规则结果冒充文档依据，也不会编造型号或参数。",
    en: "Knowledge retrieval or the model service did not respond. Please retry. Rule-based results are never presented as document evidence, and no models or specifications are invented.",
  },
  retry: { zh: "重试", en: "Retry" },
  statusPartialTitle: { zh: "部分结果 · 待确认后定稿", en: "Partial result · pending confirmation" },
  statusPartialBody: {
    zh: "以下候选仅依据已确认参数给出；未知或冲突项已显式标注，需补充后再定稿。",
    en: "Candidates below are based only on confirmed parameters; unknown or conflicting items are flagged and must be resolved before finalizing.",
  },
  statusDoneHint: { zh: "已核对完成 · 结论与出处如下", en: "Verification complete · conclusions and sources below" },
  statusDoneCustomer: { zh: "已核对完成 · 结论如下", en: "Verification complete · conclusions below" },
  // 型号生成工具面板
  toolWorkspaceTitle: { zh: "二次仪表型号配置", en: "Instrument model configurator" },
  toolBackToChat: { zh: "返回对话", en: "Back to chat" },
  toolNotice: {
    zh: "型号由勾选参数按受控选型规则生成。生成后自动回传对话；技术参数与文档出处请回对话检索核对。",
    en: "Models are generated from selected parameters under controlled rules. Results return to the chat; verify specs and document provenance there.",
  },
};

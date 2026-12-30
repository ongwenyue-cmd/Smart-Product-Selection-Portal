import type {
  ProductRecommendation,
  Requirement,
  ClarificationQuestion,
  LocalizedText,
} from "./types";

const L = (zh: string, en: string): LocalizedText => ({ zh, en });

/**
 * 示例数据（占位）：用于演示界面与数据契约。
 * 接入真实业务时，请把本文件替换为你自己的产品目录 / 术语映射 / 分类树。
 */

/** 示例手册引用 — 原型阶段示意，production 必须核对受控现行文档 */
const manualRef = {
  docName: "DEMO-1000 使用说明书",
  version: "Rev.A (示意)",
  page: "P.12 技术参数",
  url: "#doc-demo1000-manual",
};
const datasheetRef = {
  docName: "DEMO-1000 系列数据表",
  version: "2024 版 (示意)",
  page: "P.3",
  url: "#doc-demo1000-datasheet",
};

/** 示例产品：DEMO-1000 */
export const DEMO_1000: ProductRecommendation = {
  id: "demo-1000",
  product_name: "DEMO-1000",
  category: L("示例设备", "Sample device"),
  modelCode: "DEMO-1000",
  tagline: L("示例产品 · 通用型", "Sample product · standard"),
  match_status: "needs_confirmation",
  imageHint: "sample-device",
  matched_requirements: [
    L("供电 DC24V", "Supply DC24V"),
    L("RS485 通信", "RS485 communication"),
    L("防护等级 IP65", "Ingress protection IP65"),
  ],
  unverified_requirements: [
    L("环境温度范围", "Ambient temperature range"),
    L("安装方式", "Mounting method"),
  ],
  compatibility: [
    {
      requirement: L("供电 DC24V", "Supply DC24V"),
      passed: true,
      state: "verified",
    },
    {
      requirement: L("RS485 通信", "RS485 communication"),
      passed: true,
      state: "verified",
    },
    {
      requirement: L("防护等级 IP65", "Ingress protection IP65"),
      passed: true,
      state: "verified",
    },
    {
      requirement: L("环境温度范围", "Ambient temperature range"),
      passed: false,
      state: "unknown",
    },
  ],
  specifications: [
    {
      label: L("供电电压", "Supply voltage"),
      value: "DC24V",
      source: manualRef,
    },
    {
      label: L("通信接口", "Communication"),
      value: "RS485 / Modbus RTU",
      source: manualRef,
    },
    {
      label: L("工作温度", "Operating temperature"),
      value: "-10 to 55°C",
      source: manualRef,
    },
    {
      label: L("防护等级", "Ingress protection"),
      value: "IP65",
      source: manualRef,
      conflict: {
        values: ["IP65", "IP54/IP65"],
        note: L(
          "不同手册版本描述不一致，保留版本与出处，不静默合并。",
          "Different manual versions disagree; version and provenance are preserved, not silently merged."
        ),
      },
    },
    {
      label: L("安装方式", "Mounting"),
      value: "DIN 导轨 / 壁挂",
      source: datasheetRef,
    },
  ],
  strengths: [
    L("宽压供电，接线简单", "Wide-range power input, simple wiring"),
    L("标准总线接口，便于组网", "Standard bus interface, easy to network"),
    L("文档化的防护等级", "Documented ingress protection"),
  ],
  limitations: [
    L("环境温度范围与安装方式仍需核实", "Ambient temperature range and mounting method still require verification"),
  ],
  source_documents: [manualRef, datasheetRef],
  next_action: "view_details",
};

/** 备选二：示意对比机型，标记为示意 */
const DEMO_ALT: ProductRecommendation = {
  ...DEMO_1000,
  id: "demo-2000",
  product_name: "DEMO-2000",
  modelCode: "DEMO-2000",
  tagline: L("示例产品（经济型）", "Sample product (economy)"),
  match_status: "alternative",
  imageHint: "sample-device-alt",
  specifications: DEMO_1000.specifications.map((s) =>
    s.label.zh === "防护等级" ? { ...s, value: "IP54" } : s
  ),
  strengths: [
    L("基础功能齐全", "Covers basic functions"),
    L("成本更优", "Lower cost"),
  ],
  limitations: [
    L("防护等级较低（IP54），户外或潮湿环境需评估", "Lower ingress protection (IP54); assess for outdoor or damp environments"),
    L("部分参数待确认", "Some parameters to be confirmed"),
  ],
};

export const DEMO_PRODUCTS: ProductRecommendation[] = [DEMO_1000, DEMO_ALT];

/** 热门型号种子热度（用户点击/选型会在此基础上累加） */
export const HEAT_SEEDS: Record<string, number> = {
  "DEMO-1000": 120,
  "DEMO-2000": 80,
  "DEMO-3000": 45,
};

/** 按型号前缀推断所属产品大类（用于热门项带入对话） */
export function inferFamily(model: string): { zh: string; en: string } {
  if (/^DEMO-1/.test(model)) return { zh: "示例设备", en: "Sample devices" };
  if (/^DEMO-2/.test(model)) return { zh: "示例设备（经济型）", en: "Sample devices (economy)" };
  if (/^DEMO/.test(model)) return { zh: "示例设备", en: "Sample devices" };
  return { zh: "仪表", en: "Instrument" };
}

/** 澄清问题示例：安装环境 */
export const ENVIRONMENT_QUESTION: ClarificationQuestion = {
  id: "environment",
  question: L(
    "设备的安装环境是什么？",
    "What is the installation environment for the device?"
  ),
  options: [
    {
      value: "indoor",
      label: L("室内常温", "Indoor, normal temperature"),
      meaning: L("常规室内环境", "Standard indoor environment"),
    },
    {
      value: "outdoor",
      label: L("户外安装", "Outdoor"),
      meaning: L("需考虑防雨与温度变化", "Rain and temperature variation must be considered"),
    },
    {
      value: "wide",
      label: L("宽温/严苛环境", "Wide temperature / harsh"),
      meaning: L("需宽温与高防护等级", "Requires wide temperature range and high ingress protection"),
    },
    {
      value: "unknown",
      label: L("不确定", "Not sure"),
      meaning: L("保持未知，请求技术确认", "Keep as unknown and request technical confirmation"),
    },
  ],
};

/** 自然语言 → 工程术语映射（保留用户原话） */
export const TERM_MAPPINGS: Array<{
  patterns: string[];
  requirement: Omit<Requirement, "id">;
}> = [
  {
    patterns: ["24伏", "24v", "直流24"],
    requirement: {
      label: L("供电电压", "Supply voltage"),
      rawExpression: "用24伏电源",
      value: "DC24V",
      state: "mandatory",
      category: "technical",
    },
  },
  {
    patterns: ["485", "modbus", "串口"],
    requirement: {
      label: L("通信接口", "Communication interface"),
      rawExpression: "要485接口",
      value: "RS485 / Modbus RTU",
      state: "mandatory",
      category: "technical",
    },
  },
  {
    patterns: ["户外", "防水", "outdoor", "ip"],
    requirement: {
      label: L("防护等级", "Ingress protection"),
      rawExpression: "户外使用，防水一点",
      value: "Ingress protection — to be verified",
      state: "preferred",
      category: "environment",
    },
  },
  {
    patterns: ["导轨", "壁挂", "安装"],
    requirement: {
      label: L("安装方式", "Mounting"),
      rawExpression: "装在导轨上",
      value: "Mounting method — to be verified",
      state: "preferred",
      category: "technical",
    },
  },
  {
    patterns: ["稳定", "可靠", "长时间"],
    requirement: {
      label: L("可靠性要求", "Reliability requirement"),
      rawExpression: "要能长期稳定运行",
      value: "Long-term reliability — to be verified",
      state: "preferred",
      category: "functional",
    },
  },
];

/** 左侧产品分类树：大类 → 产品族 → 型号 / 工具型叶子 */
export interface CatalogNode {
  id: string;
  label: LocalizedText;
  children?: CatalogNode[];
  /** 叶子型号：点选后带入对话上下文 */
  model?: string;
  /** 工具型叶子：点选后打开型号生成工具面板（iframe，需自备 /public/tools/selector.html） */
  tool?: { category: string; series?: string; variant?: string };
}

export const CATALOG_TREE: CatalogNode[] = [
  {
    id: "cfg-line-a",
    label: L("示例产品线 A", "Sample line A"),
    children: [
      { id: "cfg-a-basic", label: L("A 系列 · 标准型", "A series · standard"), tool: { category: "demoA", series: "basic", variant: "A" } },
      { id: "cfg-a-pro", label: L("A 系列 · 增强型", "A series · enhanced"), tool: { category: "demoA", series: "pro", variant: "A+" } },
    ],
  },
  {
    id: "cfg-line-b",
    label: L("示例产品线 B", "Sample line B"),
    children: [
      { id: "cfg-b-basic", label: L("B 系列 · 标准型", "B series · standard"), tool: { category: "demoB", series: "basic", variant: "B" } },
    ],
  },
  {
    id: "cfg-line-c",
    label: L("示例产品线 C", "Sample line C"),
    children: [],
  },
];

/** 识别示例（初始展示用） */
export const INITIAL_REQUIREMENTS: Requirement[] = [
  {
    id: "req-product",
    label: L("识别产品", "Identified product"),
    value: "Sample device",
    state: "mandatory",
    category: "product",
  },
  {
    id: "req-application",
    label: L("应用场景", "Application"),
    value: "General industrial facility",
    state: "mandatory",
    category: "application",
  },
  {
    id: "req-functional",
    label: L("功能要求", "Functional requirements"),
    value: "DC24V supply; RS485 communication",
    state: "mandatory",
    category: "functional",
  },
  {
    id: "req-technical",
    label: L("技术要求", "Technical requirements"),
    value: "Environment: to be verified; IP: not specified; Mounting: not specified",
    state: "unknown",
    category: "technical",
  },
];

import type {
  SelectionResponse,
  Requirement,
  ClarificationQuestion,
  LocalizedText,
  Mode,
} from "./types";
import {
  DEMO_PRODUCTS,
  ENVIRONMENT_QUESTION,
  INITIAL_REQUIREMENTS,
  TERM_MAPPINGS,
} from "./mockData";

const L = (zh: string, en: string): LocalizedText => ({ zh, en });

/**
 * 前端原型阶段的确定性「解读引擎」。
 * 模拟未来 REST 后端返回的 typed SelectionResponse —— 前端只渲染，不自行编造规格。
 * production 时此函数替换为 fetch('/api/selection')，数据契约保持不变（Expert §10）。
 */
export function interpretMessage(
  message: string,
  currentRequirements: Requirement[],
  mode: Mode
): SelectionResponse {
  const lower = message.toLowerCase();
  const matched: string[] = [];
  const newReqs: Requirement[] = [];

  for (const mapping of TERM_MAPPINGS) {
    const hit = mapping.patterns.some((p) =>
      lower.includes(p.toLowerCase())
    );
    if (hit) {
      matched.push(mapping.requirement.label.zh);
      if (
        !currentRequirements.some(
          (r) => r.label.zh === mapping.requirement.label.zh
        )
      ) {
        newReqs.push({
          id: `req-${Date.now()}-${newReqs.length}`,
          ...mapping.requirement,
        });
      }
    }
  }

  // 探测澄清触发：提到户外/宽温等环境关键词时，追问安装环境
  const needClarify = /户外|防水|宽温|环境|outdoor|harsh/i.test(lower);

  const requirements =
    newReqs.length > 0 ? [...currentRequirements, ...newReqs] : currentRequirements;

  let clarification: ClarificationQuestion | undefined;
  if (needClarify) {
    clarification = ENVIRONMENT_QUESTION;
  }

  const engineerMode = mode === "engineer";
  const matchedTerms = matched.join("、");
  const reply: LocalizedText =
    matched.length > 0
      ? engineerMode
        ? L(
            `已归一化 ${matched.length} 项参数：${matchedTerms}。识别类别 ${/示例|device|demo/i.test(lower) ? "Sample Device" : "待定"}，置信度 ${matched.length >= 3 ? "high" : "medium"}。强制项逐条核对见右栏，未验证项保持 unknown，未作静默假设。`,
            `Normalized ${matched.length} parameters: ${matchedTerms}. Category ${/示例|device|demo/i.test(lower) ? "Sample Device" : "TBD"}, confidence ${matched.length >= 3 ? "high" : "medium"}. Mandatory checks are in the right panel; unverified items remain unknown — no silent assumptions.`
          )
        : L(
            `我理解您需要：${matchedTerms}。这些要求已整理到右侧，我会据此推荐合适的型号。`,
            `I understand you need: ${matchedTerms.replaceAll("、", ", ")}. These are listed on the right and will guide the recommendations.`
          )
      : engineerMode
      ? L(
          "未匹配到已知工程术语。可补充产品类别、应用场景、供电或通信接口信息。",
          "No engineering terms matched. Provide product category, application, supply voltage or communication interface."
        )
      : L(
          "已记录您的描述。可以补充使用场景、供电或通信要求，我会给出有依据的型号建议。",
          "Noted. You can add application, power supply or communication needs for evidence-backed recommendations."
        );

  // 结果状态判定（Expert §10 — 前端必须显式区分五种状态）
  // partial: 必须用户补充后才能定稿（触发澄清追问）
  // empty:   未识别到任何工程术语，无可依据的候选
  // done:    识别出术语且无待澄清项
  // 注：unknown 项已在需求面板与推荐卡中逐条显式标注，不再让所有命中都降级为 partial
  const status: "done" | "partial" | "empty" = emptyOrNot(matched, clarification);

  return {
    reply,
    requirements,
    clarification,
    // empty 态不返回无依据的推荐，避免"凭空匹配"（Appendix B）
    recommendations: status === "empty" ? [] : DEMO_PRODUCTS,
    meta: {
      interpretedCategory: /示例|device|demo/i.test(lower) ? "Sample Device" : undefined,
      confidence: matched.length > 0 ? "high" : "low",
      status,
    },
  };
}

function emptyOrNot(
  matched: string[],
  clarification: ClarificationQuestion | undefined
): "done" | "partial" | "empty" {
  if (matched.length === 0) return "empty";
  if (clarification) return "partial";
  return "done";
}

/** 模拟后端不可用/超时 — 供 error 态演示与测试（真实实现由 fetch 异常触发） */
export function simulateServiceError(): SelectionResponse {
  return {
    reply: L("选型服务暂时不可用，请稍后重试。", "Selection service is temporarily unavailable. Please retry."),
    requirements: INITIAL_REQUIREMENTS,
    recommendations: [],
    meta: {
      status: "error",
      errorMessage: L(
        "演示：后端服务连接超时，未返回结构化结果。前端保持上一次已核实的数据，不编造替代建议。",
        "Demo: backend connection timed out; no structured result returned. The UI keeps the last verified data and invents no substitutes."
      ),
    },
  };
}

/** 用户回答澄清问题后，更新「防护等级」需求为已确认 */
export function applyClarificationAnswer(
  value: string,
  answerLabel: string,
  requirements: Requirement[]
): Requirement[] {
  return requirements.map((r) => {
    if (r.label.zh === "防护等级" || r.label.zh === "技术要求") {
      return {
        ...r,
        value: answerLabel,
        state: value === "unknown" ? "unknown" : "mandatory",
      };
    }
    return r;
  });
}

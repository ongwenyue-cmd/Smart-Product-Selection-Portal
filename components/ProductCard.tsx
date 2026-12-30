"use client";

import { t, UI, MATCH_STATUS_LABEL } from "@/lib/i18n";
import { usePortalStore } from "@/lib/store";
import type { ProductRecommendation } from "@/lib/types";

/** 按产品大类给出几何示意（原型阶段不冒充实拍） */
function ModelIllustration({ hint }: { hint: string }) {
  const frame = (children: React.ReactNode) => (
    <svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden>
      <circle cx="40" cy="40" r="30" fill="#c4d9ec" />
      <circle cx="40" cy="40" r="22" fill="#fff" />
      {children}
    </svg>
  );

  if (hint === "spd") {
    return frame(
      <>
        <path d="M44 24 L30 44 H40 L36 56 L50 36 H40 Z" fill="#f0a500" stroke="#003d6b" strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M26 58 H54" stroke="#003d6b" strokeWidth="2" strokeLinecap="round" />
      </>
    );
  }
  if (hint === "barrier" || hint === "isolator") {
    return frame(
      <>
        <rect x="24" y="32" width="12" height="16" rx="2" fill="#003d6b" />
        <rect x="44" y="32" width="12" height="16" rx="2" fill="#003d6b" opacity=".55" />
        {hint === "barrier" ? (
          <path d="M40 22 L50 26 V36 C50 44 40 50 40 50 C40 50 30 44 30 36 V26 Z" fill="none" stroke="#f0a500" strokeWidth="2" strokeLinejoin="round" />
        ) : (
          <>
            <path d="M36 40 H44" stroke="#f0a500" strokeWidth="2" strokeLinecap="round" />
            <path d="M42 36 L46 40 L42 44" stroke="#f0a500" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </>
        )}
        <path d="M22 54 H58" stroke="#003d6b" strokeWidth="2" strokeLinecap="round" />
      </>
    );
  }
  if (hint === "motor") {
    return frame(
      <>
        <circle cx="40" cy="40" r="12" fill="none" stroke="#003d6b" strokeWidth="3" />
        <circle cx="40" cy="40" r="4" fill="#f0a500" />
        <path d="M40 22 V28 M40 52 V58 M22 40 H28 M52 40 H58" stroke="#003d6b" strokeWidth="3" strokeLinecap="round" />
      </>
    );
  }
  // 缺省产品图标
  return frame(
    <>
      <path d="M28 46 L40 24 L52 46 Z" fill="#003d6b" opacity=".9" />
      <circle cx="40" cy="40" r="6" fill="#f0a500" />
      <path d="M20 56 H60" stroke="#003d6b" strokeWidth="2" strokeLinecap="round" />
    </>
  );
}

const STATUS_CLASS: Record<string, string> = {
  exact_match: "status-exact",
  alternative: "status-alternative",
  needs_confirmation: "status-needs",
};

/** 需求匹配卡在客户模式只展示的关键参数（型号参数卡不受此限制） */
const KEY_SPEC_LABELS = ["供电电压", "通信接口", "防护等级", "工作温度"];

export default function ProductCard({ product }: { product: ProductRecommendation }) {
  const { lang, mode, comparedIds, toggleCompare } = usePortalStore();
  const isCompared = comparedIds.includes(product.id);
  const engineer = mode === "engineer";
  // 热门产品/目录点选生成的是「型号参数卡」：参数全部来自受控表，客户模式也全量展示
  const catalogCard = product.cardKind === "catalog";

  const specs = engineer || catalogCard
    ? product.specifications
    : product.specifications.filter((s) => KEY_SPEC_LABELS.includes(s.label.zh));

  return (
    <article className="product-card">
      <div className="pc-top">
        <div className="pc-image"><ModelIllustration hint={product.imageHint} /></div>
        <div className="pc-main">
          <div className="pc-name">{product.product_name}</div>
          <div className="pc-tagline">{t(product.tagline, lang)} · {t(product.category, lang)}</div>
          <span className={`pc-status ${STATUS_CLASS[product.match_status]}`}>
            {catalogCard
              ? t(UI.modelParams, lang)
              : t(MATCH_STATUS_LABEL[product.match_status], lang)}
          </span>
          {/* 型号参数卡（热门产品/目录点选）只做参数展示，不挂操作按钮 */}
          {!catalogCard && (
            <div className="pc-actions">
              <button className="btn-sm primary">{t(UI.viewDetails, lang)}</button>
              <button
                className={`btn-sm ${isCompared ? "on" : ""}`}
                onClick={() => toggleCompare(product.id)}
              >
                {isCompared ? `✓ ${t(UI.compared, lang)}` : `+ ${t(UI.compare, lang)}`}
              </button>
              {engineer ? (
                <>
                  <button className="btn-sm" onClick={(e) => e.preventDefault()}>{t(UI.exportReport, lang)}</button>
                  <button className="btn-sm" onClick={(e) => e.preventDefault()}>{t(UI.engineerReview, lang)}</button>
                </>
              ) : (
                <button className="btn-sm">{t(UI.askEngineer, lang)}</button>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="pc-body">
        <div className="pc-grid">
          <div>
            <div className="pc-block-title">
              {catalogCard ? `≡ ${t(UI.modelNotes, lang)}` : `✓ ${t(UI.matchReasons, lang)}`}
            </div>
            <ul className="pc-list">
              {product.matched_requirements.map((r, i) => (
                <li key={i}>{t(r, lang)}</li>
              ))}
            </ul>
            {engineer && product.compatibility.length > 0 && (
              <>
                <div className="pc-block-title" style={{ marginTop: 10 }}>⊘ {t(UI.compatibility, lang)}</div>
                {product.compatibility.map((c, i) => (
                  <div className="compat-row" key={i}>
                    <span className={c.passed ? "compat-ok" : "compat-no"}>{c.passed ? "✓" : "✗"}</span>
                    <span>{t(c.requirement, lang)}</span>
                    <span className={`state-tag state-${c.state === "verified" ? "mandatory" : c.state === "conflict" ? "preferred" : "unknown"}`}>
                      {c.state === "verified"
                        ? lang === "zh" ? "已核实" : "verified"
                        : c.state === "conflict"
                        ? lang === "zh" ? "冲突" : "conflict"
                        : lang === "zh" ? "待核实" : "to verify"}
                    </span>
                  </div>
                ))}
                <div className="engineer-only" style={{ marginTop: 10 }}>
                  {lang === "zh"
                    ? `未验证要求：${product.unverified_requirements.map((u) => t(u, lang)).join("、") || "无"}`
                    : `Unverified: ${product.unverified_requirements.map((u) => t(u, lang)).join(", ") || "none"}`}
                </div>
              </>
            )}
            {!engineer && product.compatibility.length > 0 && (
              <div className="cust-compat">
                {lang === "zh"
                  ? `✓ 多数要求满足；${product.unverified_requirements.length} 项需进一步确认`
                  : `✓ Most requirements met; ${product.unverified_requirements.length} to confirm`}
              </div>
            )}
          </div>
          <div>
            <div className="pc-block-title">
              {engineer ? t(UI.fullSpecs, lang) : t(UI.keySpecs, lang)}
            </div>
            <table className="spec-table">
              <tbody>
                {specs.map((s, i) => (
                  <tr key={i}>
                    <td>{t(s.label, lang)}</td>
                    <td>
                      <span className="spec-val">{s.value}</span>
                      {s.conflict && (
                        <>
                          <span className="conflict-flag">
                            {lang === "zh" ? "版本冲突" : "version conflict"}
                          </span>
                          {engineer && (
                            <div className="conflict-note">
                              {t(s.conflict.note, lang)} ({s.conflict.values.join(" / ")})
                            </div>
                          )}
                        </>
                      )}
                    </td>
                    {engineer && (
                      <td className="spec-source">
                        {s.source
                          ? `${s.source.docName}${s.source.version ? " · " + s.source.version : ""}${s.source.page ? " · " + s.source.page : ""}`
                          : "—"}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {!engineer && !catalogCard && (
              <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
                {lang === "zh"
                  ? "仅显示关键参数；切换到工程师模式查看完整规格与冲突值。"
                  : "Key parameters only. Switch to engineer mode for full specs and conflicts."}
              </div>
            )}
          </div>
        </div>

        {product.limitations.length > 0 && (
          <>
            <div className="pc-block-title" style={{ marginTop: 12 }}>{t(UI.limitations, lang)}</div>
            <div className="limit-box">
              {product.limitations.map((l, i) => (
                <div key={i}>• {t(l, lang)}</div>
              ))}
            </div>
          </>
        )}

        {/* 型号参数卡不展示「文档依据」行 */}
        {!catalogCard && product.source_documents.length > 0 && (
          <>
            <div className="pc-block-title" style={{ marginTop: 12 }}>{t(UI.evidence, lang)}</div>
            {product.source_documents.map((d, i) => (
              <a className="evidence-link" href={d.url || "#"} key={i} onClick={(e) => e.preventDefault()}>
                ↗ {d.docName}
                {engineer && (
                  <>
                    {d.version ? ` · ${d.version}` : ""}{d.page ? ` · ${d.page}` : ""}
                  </>
                )}
              </a>
            ))}
          </>
        )}

        {engineer && (
          <div className="engineer-only">
            <b>{lang === "zh" ? "工程师视图" : "Engineer view"}</b> · {lang === "zh"
              ? "所有参数均链接到原始文档与页码；未核实项以“待确认”显式标注，不作静默假设。"
              : "All parameters link to source documents and pages; unverified items are explicitly flagged, never silently assumed."}
          </div>
        )}
      </div>
    </article>
  );
}

"use client";

import { t, UI, MATCH_STATUS_LABEL } from "@/lib/i18n";
import { usePortalStore } from "@/lib/store";

export default function ComparisonModal() {
  const { lang, comparedIds, recommendations, clearCompare } = usePortalStore();
  const products = recommendations.filter((p) => comparedIds.includes(p.id));
  if (products.length === 0) return null;

  const specLabels = products[0].specifications.map((s) => s.label);

  return (
    <div className="overlay" onClick={clearCompare}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t(UI.comparisonPanel, lang)}</h3>
          <button className="close-x" onClick={clearCompare}>×</button>
        </div>
        <table className="cmp-table">
          <thead>
            <tr>
              <th>{lang === "zh" ? "对比项" : "Item"}</th>
              {products.map((p) => <th className="prod" key={p.id}>{p.product_name}</th>)}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>{lang === "zh" ? "匹配状态" : "Match status"}</td>
              {products.map((p) => <td key={p.id}>{t(MATCH_STATUS_LABEL[p.match_status], lang)}</td>)}
            </tr>
            {specLabels.map((label, i) => (
              <tr key={i}>
                <td>{t(label, lang)}</td>
                {products.map((p) => (
                  <td key={p.id}>
                    {p.specifications.find((s) => s.label.zh === label.zh)?.value || "—"}
                  </td>
                ))}
              </tr>
            ))}
            <tr>
              <td>{t(UI.limitations, lang)}</td>
              {products.map((p) => (
                <td key={p.id}>{p.limitations.map((l) => t(l, lang)).join("；")}</td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

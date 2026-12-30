/** 轻量 Markdown → HTML（仅渲染模型回答需要的部分：表格/标题/列表/粗体/换行）
 *  cites=false 时把正文里的 [编号] 引用标记整段抹掉（客户模式不展示出处） */
export function renderAnswer(md: string, opts?: { cites?: boolean }): string {
  const showCites = opts?.cites !== false;
  const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const lines = md.split("\n");
  const out: string[] = [];
  let i = 0;
  const inline = (s: string) =>
    escape(s)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(
        /(^|[\s(])\[(\d+)\]/g,
        showCites ? '$1<span class="cite">[$2]</span>' : "$1"
      )
      .replace(/([^\s])\[(\d+)\]/g, showCites ? '$1<span class="cite">[$2]</span>' : "$1")
      .replace(/`([^`]+)`/g, "<code>$1</code>");

  while (i < lines.length) {
    const line = lines[i];
    // 表格
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|[\s\-:|]+\|\s*$/.test(lines[i + 1])) {
      const header = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(splitRow(lines[i])); i++; }
      out.push(`<table class="rag-table"><thead><tr>${header.map((h) => `<th>${inline(h)}</th>`).join("")}</tr></thead><tbody>${rows
        .map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }
    if (/^#{1,4}\s/.test(line)) { out.push(`<div class="rag-h">${inline(line.replace(/^#{1,4}\s/, ""))}</div>`); i++; continue; }
    if (/^\s*[-*]\s/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s/.test(lines[i])) { items.push(`<li>${inline(lines[i].replace(/^\s*[-*]\s/, ""))}</li>`); i++; }
      out.push(`<ul class="rag-list">${items.join("")}</ul>`);
      continue;
    }
    if (!line.trim()) { out.push('<div class="rag-gap"></div>'); i++; continue; }
    out.push(`<div class="rag-p">${inline(line)}</div>`);
    i++;
  }
  return out.join("");
}

function splitRow(line: string): string[] {
  return line.trim().replace(/^\||\|$/g, "").split("|").map((s) => s.trim());
}

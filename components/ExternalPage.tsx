"use client";

interface Props {
  title: string;
  url: string;
  lang: "zh" | "en";
  onBack: () => void;
}

/** 一级外链界面：主内容区嵌入 OA 页面，并提供新窗口打开与返回对话 */
export default function ExternalPage({ title, url, lang, onBack }: Props) {
  return (
    <main className="center tool-center">
      <div className="tool-head">
        <div className="tool-head-title">
          <div>
            <h1>{title}</h1>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <a className="tool-back" href={url} target="_blank" rel="noopener noreferrer">
            {lang === "zh" ? "在新窗口打开 ↗" : "Open in new tab ↗"}
          </a>
          <button className="tool-back" onClick={onBack}>
            ← {lang === "zh" ? "返回对话" : "Back to chat"}
          </button>
        </div>
      </div>
      <iframe
        className="tool-frame"
        src={url}
        title={title}
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
      />
    </main>
  );
}

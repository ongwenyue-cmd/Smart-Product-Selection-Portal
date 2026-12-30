"use client";

import { useCallback, useEffect, useState } from "react";

interface BrowseEntry {
  name: string;
  path: string;
  type: "dir" | "file";
}
interface BrowseData {
  current: string;
  parent: string;
  entries: BrowseEntry[];
}

interface Props {
  lang: "zh" | "en";
  onBack: () => void;
}

const tr = (lang: string, a: string, b: string) => (lang === "zh" ? a : b);
/** 从已固化路径取目录作为浏览起点（纯字符串处理，服务端会再校验） */
const dirOf = (p: string) => (p ? p.replace(/[\\/][^\\/]*$/, "") : "");

/** 价格查询：本地 HTML 程序，路径固化在服务端，程序本体不被平台复制或存储 */
export default function LocalHtmlPage({ lang, onBack }: Props) {
  const [filePath, setFilePath] = useState("");
  const [exists, setExists] = useState(false);
  const [msg, setMsg] = useState("");
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browse, setBrowse] = useState<BrowseData | null>(null);
  const [browseDir, setBrowseDir] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  const loadStatus = useCallback(async () => {
    try {
      const r = await fetch("/api/local-html", { cache: "no-store" });
      const d = await r.json();
      setFilePath(d.path || "");
      setExists(!!d.exists);
    } catch {
      /* 忽略 */
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const doBrowse = async (dir?: string) => {
    try {
      const r = await fetch("/api/local-html", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "browse", dir: dir || "" }),
      });
      const d = await r.json();
      setBrowse(d);
      setBrowseDir(d.current || "");
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const openBrowse = () => {
    setBrowseOpen(true);
    setMsg("");
    doBrowse(dirOf(filePath));
  };

  const pickFile = async (p: string) => {
    try {
      const r = await fetch("/api/local-html", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set", path: p }),
      });
      const d = await r.json();
      if (!d.ok) {
        setMsg(d.error || tr(lang, "设置失败", "Failed to set path"));
        return;
      }
      setBrowseOpen(false);
      setMsg("");
      setFilePath(d.filePath || p);
      setExists(true);
      setReloadKey((k) => k + 1);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <main className="center tool-center">
      <div className="tool-head">
        <div className="tool-head-title">
          <div>
            <h1>{tr(lang, "价格查询", "Price Lookup")}</h1>
            <div className="tool-head-sub">
              {exists
                ? tr(lang, `已固化程序：${filePath}`, `Pinned program: ${filePath}`)
                : tr(lang, "尚未选择本地程序", "No local program selected")}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button className="tool-back" onClick={openBrowse}>
            {tr(lang, "选择程序位置", "Choose program")}
          </button>
          {exists && (
            <button
              className="tool-back"
              onClick={async () => {
                await fetch("/api/local-html", {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ action: "clear" }),
                });
                setFilePath("");
                setExists(false);
                setReloadKey((k) => k + 1);
              }}
            >
              {tr(lang, "清除", "Clear")}
            </button>
          )}
          <button className="tool-back" onClick={onBack}>
            ← {tr(lang, "返回对话", "Back to chat")}
          </button>
        </div>
      </div>

      {msg && <div className="kb-msg" style={{ margin: 8 }}>{msg}</div>}

      <iframe
        key={reloadKey}
        className="tool-frame"
        src="/api/local-html/serve"
        title={tr(lang, "价格查询程序", "Price lookup program")}
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
      />

      {browseOpen && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setBrowseOpen(false); }}>
          <div className="modal" style={{ width: "min(720px, 96vw)" }}>
            <div className="modal-head">
              <h3>{tr(lang, "选择本地 HTML 程序", "Select local HTML program")}</h3>
              <button className="close-x" onClick={() => setBrowseOpen(false)}>×</button>
            </div>
            <div style={{ padding: "14px 20px" }}>
              <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>
                {tr(lang, "只显示文件夹与 .html / .htm 文件；平台仅记录路径，不复制程序。", "Only folders and .html / .htm files are shown. The platform stores only the path, never a copy.")}
              </div>
              <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 10 }}>
                <button className="tool-back" onClick={() => doBrowse(browse?.parent)} disabled={!browse || browse.parent === browse.current}>
                  ↑ {tr(lang, "上级", "Up")}
                </button>
                <input
                  className="login-input"
                  style={{ flex: 1 }}
                  value={browseDir}
                  onChange={(e) => setBrowseDir(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") doBrowse(browseDir); }}
                  placeholder={tr(lang, "输入文件夹路径后回车", "Type a folder path and press Enter")}
                />
                <button className="tool-back" onClick={() => doBrowse(browseDir)}>
                  {tr(lang, "定位", "Go")}
                </button>
              </div>
              <div style={{ border: "1px solid var(--line)", borderRadius: 8, maxHeight: "46vh", overflow: "auto" }}>
                {!browse || browse.entries.length === 0 ? (
                  <div style={{ padding: 16, color: "var(--muted)", fontSize: 13 }}>
                    {tr(lang, "此目录没有可显示的文件夹或 HTML 文件。", "No folders or HTML files in this directory.")}
                  </div>
                ) : (
                  browse.entries.map((e) => (
                    <button
                      key={e.path}
                      onClick={() => (e.type === "dir" ? doBrowse(e.path) : pickFile(e.path))}
                      style={{
                        display: "flex", width: "100%", gap: 8, alignItems: "center",
                        padding: "9px 12px", border: 0, borderBottom: "1px solid var(--line)",
                        background: "transparent", cursor: "pointer", textAlign: "left", fontSize: 13,
                        color: e.type === "dir" ? "var(--brand)" : "var(--text)",
                      }}
                    >
                      <span style={{ color: "var(--muted)" }}>{e.type === "dir" ? "▸" : "·"}</span>
                      <span>{e.name}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

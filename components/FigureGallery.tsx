"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { FigureRef } from "@/lib/rag/figures";
import type { Lang, Mode } from "@/lib/types";

interface Props {
  figures: FigureRef[];
  mode: Mode;
  lang: Lang;
}

/**
 * 说明书原图卡片：接线图/尺寸图/结构图直接展示，
 * 卡片内可滚动浏览，点击任意图可全屏放大查看线号与端子细节。
 */
export default function FigureGallery({ figures, mode, lang }: Props) {
  const [zoom, setZoom] = useState<FigureRef | null>(null);
  const [failed, setFailed] = useState<Record<string, boolean>>({});

  const close = useCallback(() => setZoom(null), []);

  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [zoom, close]);

  if (!figures?.length) return null;

  return (
    <>
      <div className="msg-figures">
        {figures.map((f) => {
          const key = `${f.docId}-${f.page}`;
          const meta = mode === "engineer"
            ? `${f.caption} · ${f.filename}`
            : (lang === "zh" ? "点击可放大查看" : "Click to enlarge");
          return (
            <figure className="msg-figure" key={key}>
              <div className="msg-figure-head">
                <span className="msg-figure-title">{f.title}</span>
                <span className="msg-figure-meta">{meta}</span>
              </div>
              {failed[key] ? (
                <div className="msg-figure-fail">
                  {lang === "zh" ? "图示加载失败，请重新提问或检查资料文件" : "Failed to load figure"}
                </div>
              ) : (
                <button
                  type="button"
                  className="msg-figure-canvas"
                  onClick={() => setZoom(f)}
                  aria-label={lang === "zh" ? "放大查看图示" : "Enlarge figure"}
                >
                  {/* 原图由服务端按页渲染，固定 URL 可长缓存；不设置固定宽高，避免不同纸张尺寸被拉伸 */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={f.url}
                    alt={f.title}
                    loading="lazy"
                    onError={() => setFailed((s) => ({ ...s, [key]: true }))}
                  />
                </button>
              )}
            </figure>
          );
        })}
      </div>

      {/* 放大层挂到 body：消息区在滚动容器里，留在原地会被祖先的层叠上下文/裁剪挡住顶栏 */}
      {zoom && typeof document !== "undefined"
        ? createPortal(
            <div className="fig-zoom" role="dialog" aria-modal="true" onClick={close}>
              <div className="fig-zoom-bar">
                <span className="fig-zoom-title">
                  {zoom.title}
                  {mode === "engineer" ? ` · ${zoom.caption} · ${zoom.filename}` : ""}
                </span>
                <button type="button" className="fig-zoom-close" onClick={close} aria-label={lang === "zh" ? "关闭" : "Close"}>
                  {lang === "zh" ? "关闭" : "Close"}
                </button>
              </div>
              <div className="fig-zoom-scroll" onClick={(e) => e.stopPropagation()}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={zoom.url} alt={zoom.title} />
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

import {
  Eraser,
  Maximize2,
  Minimize2,
  PaintBucket,
  Paintbrush,
  Palette,
  RotateCcw,
  Undo2,
} from 'lucide-react';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import type { TranslationDictionary } from '../../i18n/translations';
import { speechService } from '../../services/speechService';
import type { UiLanguage } from '../../types/curriculum';
import {
  DRAW_COLOR_PALETTE,
  floodFillCanvas,
  hexToRgbTuple,
  renderBlankCanvas,
  renderGuidedTemplate,
  renderScenePrompt,
  type GuidedColorChallenge,
  type PictureDescriptionScene,
} from './drawTemplates';

export type DrawToolMode = 'brush' | 'fill' | 'eraser';

export interface DrawCanvasHandle {
  exportPngBase64: () => string;
  getContext: () => CanvasRenderingContext2D | null;
  hasContent: () => boolean;
  undo: () => void;
  clear: () => void;
  drawSvgOnCanvas: (svgMarkup: string) => Promise<boolean>;
}

interface DrawCanvasBoardProps {
  uiLanguage: UiLanguage;
  mode: 'guided_color' | 'free_draw' | 'describe_picture';
  guidedChallengeId?: GuidedColorChallenge['id'];
  scenePromptId?: PictureDescriptionScene['id'];
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
  extraTopControls?: React.ReactNode;
  onSpeak: (text: string) => void;
  onPlayTap: () => void;
  onStrokeStart?: () => void;
  onStrokeEnd?: (hasContent: boolean) => void;
  onCanvasCleared?: () => void;
  t: TranslationDictionary;
}

const BRUSH_SIZE_PRESETS = [3, 7, 12, 20, 30] as const;

function isVeryLightColor(hex: string): boolean {
  const [r, g, b] = hexToRgbTuple(hex);
  return r * 0.299 + g * 0.587 + b * 0.114 > 205;
}

export const DrawCanvasBoard = forwardRef<DrawCanvasHandle, DrawCanvasBoardProps>(
  function DrawCanvasBoard(
    {
      uiLanguage,
      mode,
      guidedChallengeId = 'apple',
      scenePromptId = 'classroom',
      isFullscreen = true,
      onToggleFullscreen,
      extraTopControls,
      onSpeak,
      onPlayTap,
      onStrokeStart,
      onStrokeEnd,
      onCanvasCleared,
      t,
    },
    ref
  ) {
    const stageRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

    // Offscreen reference of the clean template/scene so erasing restores outlines & backgrounds
    const baseSceneCanvasRef = useRef<HTMLCanvasElement | null>(null);
    // GPU-only offscreen canvas snapshots avoid slow synchronous getImageData stalls on pointerDown
    const historyRef = useRef<HTMLCanvasElement[]>([]);
    const isDrawingRef = useRef(false);
    const pendingResizeRef = useRef(false);
    const activePointerIdRef = useRef<number | null>(null);
    const activeStrokePaintRef = useRef<string | CanvasPattern>(DRAW_COLOR_PALETTE[0].hex);
    const activeStrokeWidthRef = useRef<number>(8);
    const lastPosRef = useRef<{ x: number; y: number } | null>(null);
    const lastMidRef = useRef<{ x: number; y: number } | null>(null);
    const cachedRectRef = useRef<DOMRect | null>(null);
    const hasDrawnRef = useRef(false);

    const [tool, setTool] = useState<DrawToolMode>(mode === 'guided_color' ? 'fill' : 'brush');
    const [selectedHex, setSelectedHex] = useState<string>(DRAW_COLOR_PALETTE[0].hex);
    const [brushSize, setBrushSize] = useState<number>(8);
    const [canUndo, setCanUndo] = useState(false);

    const applyStrokeStyle = useCallback(
      (ctx: CanvasRenderingContext2D, paint: string | CanvasPattern, width: number) => {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.strokeStyle = paint;
        ctx.fillStyle = paint;
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
      },
      []
    );

    const getCtx = useCallback((): CanvasRenderingContext2D | null => {
      if (ctxRef.current && ctxRef.current.canvas === canvasRef.current) {
        return ctxRef.current;
      }
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const ctx = canvas.getContext('2d');
      ctxRef.current = ctx;
      return ctx;
    }, []);

    const renderBaseSceneInto = useCallback(
      (targetCtx: CanvasRenderingContext2D, width: number, height: number) => {
        if (mode === 'guided_color') {
          renderGuidedTemplate(targetCtx, width, height, guidedChallengeId);
        } else if (mode === 'describe_picture') {
          renderScenePrompt(targetCtx, width, height, scenePromptId);
        } else {
          renderBlankCanvas(targetCtx, width, height);
        }
      },
      [guidedChallengeId, mode, scenePromptId]
    );

    const syncBaseSceneOffscreen = useCallback(
      (width: number, height: number, sourceCanvas?: HTMLCanvasElement) => {
        if (width <= 0 || height <= 0) return;
        const base = baseSceneCanvasRef.current ?? document.createElement('canvas');
        base.width = width;
        base.height = height;
        const baseCtx = base.getContext('2d');
        if (!baseCtx) return;

        if (sourceCanvas) {
          baseCtx.clearRect(0, 0, width, height);
          baseCtx.drawImage(sourceCanvas, 0, 0, width, height);
        } else {
          renderBaseSceneInto(baseCtx, width, height);
        }
        baseSceneCanvasRef.current = base;
      },
      [renderBaseSceneInto]
    );

    const pushHistorySnapshot = useCallback(() => {
      const canvas = canvasRef.current;
      if (!canvas || canvas.width === 0 || canvas.height === 0) return;
      const snap = document.createElement('canvas');
      snap.width = canvas.width;
      snap.height = canvas.height;
      const snapCtx = snap.getContext('2d');
      if (!snapCtx) return;
      snapCtx.drawImage(canvas, 0, 0);
      historyRef.current = [...historyRef.current.slice(-14), snap];
      setCanUndo(true);
    }, []);

    const initCanvasContent = useCallback(() => {
      isDrawingRef.current = false;
      activePointerIdRef.current = null;
      lastPosRef.current = null;
      lastMidRef.current = null;
      cachedRectRef.current = null;

      const canvas = canvasRef.current;
      const ctx = getCtx();
      if (!canvas || !ctx) return;

      renderBaseSceneInto(ctx, canvas.width, canvas.height);
      syncBaseSceneOffscreen(canvas.width, canvas.height, canvas);

      historyRef.current = [];
      hasDrawnRef.current = false;
      setCanUndo(false);
    }, [getCtx, renderBaseSceneInto, syncBaseSceneOffscreen]);

    const handleUndo = useCallback(() => {
      if (historyRef.current.length === 0) return;
      isDrawingRef.current = false;
      activePointerIdRef.current = null;
      lastPosRef.current = null;
      lastMidRef.current = null;

      onPlayTap();
      const canvas = canvasRef.current;
      const ctx = getCtx();
      if (!canvas || !ctx) return;

      const last = historyRef.current[historyRef.current.length - 1];
      historyRef.current = historyRef.current.slice(0, -1);

      ctx.save();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const fit = Math.min(canvas.width / last.width, canvas.height / last.height);
      const dw = last.width * fit;
      const dh = last.height * fit;
      ctx.drawImage(last, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
      ctx.restore();

      const remaining = historyRef.current.length > 0;
      hasDrawnRef.current = remaining;
      setCanUndo(remaining);
      if (remaining) {
        onStrokeEnd?.(true);
      } else {
        onCanvasCleared?.();
      }
    }, [getCtx, onCanvasCleared, onPlayTap, onStrokeEnd]);

    useImperativeHandle(
      ref,
      () => ({
        exportPngBase64: () => {
          const canvas = canvasRef.current;
          if (!canvas) return '';
          return canvas.toDataURL('image/png');
        },
        getContext: () => getCtx(),
        hasContent: () => hasDrawnRef.current || historyRef.current.length > 0,
        undo: handleUndo,
        clear: () => {
          initCanvasContent();
          onCanvasCleared?.();
        },
        drawSvgOnCanvas: (svgMarkup: string) => {
          return new Promise<boolean>((resolve) => {
            const canvas = canvasRef.current;
            const ctx = getCtx();
            if (!canvas || !ctx || !svgMarkup.trim()) {
              resolve(false);
              return;
            }

            pushHistorySnapshot();
            const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const img = new Image();

            img.onload = () => {
              ctx.save();
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              // Contain the 560x360 artwork cleanly centered without cropping edges
              const scale = Math.min(canvas.width / 560, canvas.height / 360);
              const drawW = 560 * scale;
              const drawH = 360 * scale;
              const dx = (canvas.width - drawW) / 2;
              const dy = (canvas.height - drawH) / 2;
              ctx.drawImage(img, dx, dy, drawW, drawH);
              ctx.restore();
              hasDrawnRef.current = true;
              URL.revokeObjectURL(url);
              resolve(true);
            };

            img.onerror = () => {
              historyRef.current = historyRef.current.slice(0, -1);
              setCanUndo(historyRef.current.length > 0);
              URL.revokeObjectURL(url);
              resolve(false);
            };

            img.src = url;
          });
        },
      }),
      [getCtx, handleUndo, initCanvasContent, onCanvasCleared, pushHistorySnapshot]
    );

    // Responsive edge-to-edge backing buffer sized to container while preserving strokes across resizes
    useEffect(() => {
      const stage = stageRef.current;
      const canvas = canvasRef.current;
      if (!stage || !canvas) return;

      const syncCanvasSize = () => {
        if (isDrawingRef.current) {
          pendingResizeRef.current = true;
          return;
        }
        const rect = stage.getBoundingClientRect();
        if (rect.width < 20 || rect.height < 20) return;

        // Cap longest edge around 960px so drawing stays buttery 60-120fps & PNG upload is light
        const dprCap = Math.min(window.devicePixelRatio || 1, 1.5);
        const rawW = rect.width * dprCap;
        const rawH = rect.height * dprCap;
        const scale = Math.min(1, 960 / Math.max(rawW, rawH));
        const targetW = Math.max(320, Math.round(rawW * scale));
        const targetH = Math.max(220, Math.round(rawH * scale));

        if (canvas.width === targetW && canvas.height === targetH) return;

        let prevSnap: HTMLCanvasElement | null = null;
        if (hasDrawnRef.current && canvas.width > 0 && canvas.height > 0) {
          prevSnap = document.createElement('canvas');
          prevSnap.width = canvas.width;
          prevSnap.height = canvas.height;
          prevSnap.getContext('2d')?.drawImage(canvas, 0, 0);
        }

        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = getCtx();
        if (!ctx) return;

        if (prevSnap) {
          ctx.save();
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, targetW, targetH);
          const fit = Math.min(targetW / prevSnap.width, targetH / prevSnap.height);
          const dw = prevSnap.width * fit;
          const dh = prevSnap.height * fit;
          ctx.drawImage(prevSnap, (targetW - dw) / 2, (targetH - dh) / 2, dw, dh);
          ctx.restore();
          syncBaseSceneOffscreen(targetW, targetH);
        } else {
          initCanvasContent();
        }
      };

      syncCanvasSize();
      const ro = new ResizeObserver(syncCanvasSize);
      ro.observe(stage);
      return () => ro.disconnect();
    }, [getCtx, initCanvasContent, syncBaseSceneOffscreen]);

    useEffect(() => {
      setTool(mode === 'guided_color' ? 'fill' : 'brush');
    }, [mode]);

    useEffect(() => {
      initCanvasContent();
    }, [mode, guidedChallengeId, scenePromptId, initCanvasContent]);

    const toCanvasPoint = (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      const rect = cachedRectRef.current ?? canvas?.getBoundingClientRect();
      if (!canvas || !rect || rect.width === 0 || rect.height === 0) {
        return { x: 0, y: 0 };
      }
      return {
        x: ((clientX - rect.left) / rect.width) * canvas.width,
        y: ((clientY - rect.top) / rect.height) * canvas.height,
      };
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (isDrawingRef.current && activePointerIdRef.current !== null) return;
      e.preventDefault();
      speechService.unlockTts();

      const canvas = canvasRef.current;
      const ctx = getCtx();
      if (!ctx || !canvas) return;

      cachedRectRef.current = canvas.getBoundingClientRect();
      onStrokeStart?.();
      const pos = toCanvasPoint(e.clientX, e.clientY);

      if (tool === 'fill') {
        pushHistorySnapshot();
        const filled = floodFillCanvas(
          ctx,
          pos.x,
          pos.y,
          selectedHex,
          mode === 'guided_color'
        );
        if (!filled) {
          historyRef.current = historyRef.current.slice(0, -1);
          setCanUndo(historyRef.current.length > 0);
        } else {
          hasDrawnRef.current = true;
          onStrokeEnd?.(true);
        }
        return;
      }

      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failure on synthetic pointers
      }
      pushHistorySnapshot();
      isDrawingRef.current = true;
      activePointerIdRef.current = e.pointerId;
      hasDrawnRef.current = true;
      lastPosRef.current = pos;
      lastMidRef.current = pos;

      let strokePaint: string | CanvasPattern = selectedHex;
      if (tool === 'eraser') {
        if (mode !== 'free_draw' && baseSceneCanvasRef.current) {
          strokePaint = ctx.createPattern(baseSceneCanvasRef.current, 'no-repeat') ?? '#ffffff';
        } else {
          strokePaint = '#ffffff';
        }
      }

      const strokeWidth = tool === 'eraser' ? Math.max(24, brushSize * 2.35) : brushSize;
      activeStrokePaintRef.current = strokePaint;
      activeStrokeWidthRef.current = strokeWidth;

      applyStrokeStyle(ctx, strokePaint, strokeWidth);

      ctx.beginPath();
      ctx.arc(pos.x, pos.y, strokeWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!isDrawingRef.current || !lastPosRef.current || !lastMidRef.current) return;
      if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
        return;
      }
      const ctx = getCtx();
      if (!ctx) return;

      // Always keep exact chosen color & width locked against any context reset
      applyStrokeStyle(ctx, activeStrokePaintRef.current, activeStrokeWidthRef.current);

      const nativeEvt = e.nativeEvent as PointerEvent;
      const coalesced =
        typeof nativeEvt.getCoalescedEvents === 'function'
          ? nativeEvt.getCoalescedEvents()
          : null;
      const events = coalesced && coalesced.length > 0 ? coalesced : [nativeEvt];

      ctx.beginPath();
      ctx.moveTo(lastMidRef.current.x, lastMidRef.current.y);

      for (const evt of events) {
        const pt = toCanvasPoint(evt.clientX, evt.clientY);
        const mid = {
          x: (lastPosRef.current.x + pt.x) / 2,
          y: (lastPosRef.current.y + pt.y) / 2,
        };
        ctx.quadraticCurveTo(lastPosRef.current.x, lastPosRef.current.y, mid.x, mid.y);
        lastPosRef.current = pt;
        lastMidRef.current = mid;
      }

      ctx.stroke();
    };

    const finishStroke = (e?: React.PointerEvent<HTMLCanvasElement>) => {
      if (!isDrawingRef.current) return;
      if (e && activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
        return;
      }

      const ctx = getCtx();
      if (ctx && lastPosRef.current && lastMidRef.current) {
        applyStrokeStyle(ctx, activeStrokePaintRef.current, activeStrokeWidthRef.current);
        ctx.beginPath();
        ctx.moveTo(lastMidRef.current.x, lastMidRef.current.y);
        ctx.lineTo(lastPosRef.current.x, lastPosRef.current.y);
        ctx.stroke();
      }
      if (e) {
        try {
          if (canvasRef.current?.hasPointerCapture(e.pointerId)) {
            canvasRef.current.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore
        }
      }
      isDrawingRef.current = false;
      activePointerIdRef.current = null;
      lastPosRef.current = null;
      lastMidRef.current = null;
      cachedRectRef.current = null;

      if (pendingResizeRef.current) {
        pendingResizeRef.current = false;
        const stage = stageRef.current;
        const canvas = canvasRef.current;
        const currentCtx = getCtx();
        if (stage && canvas && currentCtx) {
          const rect = stage.getBoundingClientRect();
          const dprCap = Math.min(window.devicePixelRatio || 1, 1.5);
          const rawW = rect.width * dprCap;
          const rawH = rect.height * dprCap;
          const scale = Math.min(1, 960 / Math.max(rawW, rawH));
          const targetW = Math.max(320, Math.round(rawW * scale));
          const targetH = Math.max(220, Math.round(rawH * scale));
          if (rect.width >= 20 && rect.height >= 20 && (canvas.width !== targetW || canvas.height !== targetH)) {
            const snap = document.createElement('canvas');
            snap.width = canvas.width;
            snap.height = canvas.height;
            snap.getContext('2d')?.drawImage(canvas, 0, 0);
            canvas.width = targetW;
            canvas.height = targetH;
            currentCtx.save();
            currentCtx.fillStyle = '#ffffff';
            currentCtx.fillRect(0, 0, targetW, targetH);
            const fit = Math.min(targetW / snap.width, targetH / snap.height);
            const dw = snap.width * fit;
            const dh = snap.height * fit;
            currentCtx.drawImage(snap, (targetW - dw) / 2, (targetH - dh) / 2, dw, dh);
            currentCtx.restore();
            syncBaseSceneOffscreen(targetW, targetH);
          }
        }
      }

      onStrokeEnd?.(hasDrawnRef.current || historyRef.current.length > 0);
    };

    const previewDotSize = Math.max(4, Math.min(18, Math.round(brushSize * 0.55)));
    const isPresetColor = DRAW_COLOR_PALETTE.some(
      (c) => c.hex.toLowerCase() === selectedHex.toLowerCase()
    );
    const customLight = !isPresetColor && isVeryLightColor(selectedHex);

    return (
      <div className="relative flex flex-1 min-h-0 flex-col gap-1.5">
        {/* Unified Top Settings Area: Tools + AI Controls + Fullscreen + Colors + Stroke Size */}
        <div className="shrink-0 flex flex-col gap-1.5 rounded-2xl border border-slate-200/90 dark:border-slate-700 bg-white/95 dark:bg-[var(--lk-surface)] p-2 shadow-2xs">
          {/* Row 1: Drawing Tools + Fullscreen + Mode/AI Controls */}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="inline-flex items-center gap-1 rounded-full border border-slate-200/90 dark:border-slate-700 bg-[#F8FAFC] dark:bg-[var(--lk-surface-alt)] p-0.5">
              <button
                type="button"
                title={t.drawToolBrush}
                aria-label={t.drawToolBrush}
                onClick={() => {
                  onPlayTap();
                  setTool('brush');
                }}
                className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors cursor-pointer ${
                  tool === 'brush'
                    ? 'bg-[var(--lk-accent)] text-[var(--lk-accent-ink)]'
                    : 'text-[var(--lk-text)] hover:bg-white dark:hover:bg-slate-800'
                }`}
              >
                <Paintbrush className="h-3.5 w-3.5" aria-hidden="true" />
              </button>

              <button
                type="button"
                title={t.drawToolFill}
                aria-label={t.drawToolFill}
                onClick={() => {
                  onPlayTap();
                  setTool('fill');
                }}
                className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors cursor-pointer ${
                  tool === 'fill'
                    ? 'bg-[var(--lk-accent)] text-[var(--lk-accent-ink)]'
                    : 'text-[var(--lk-text)] hover:bg-white dark:hover:bg-slate-800'
                }`}
              >
                <PaintBucket className="h-3.5 w-3.5" aria-hidden="true" />
              </button>

              <button
                type="button"
                title={t.drawToolEraser}
                aria-label={t.drawToolEraser}
                onClick={() => {
                  onPlayTap();
                  setTool('eraser');
                }}
                className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors cursor-pointer ${
                  tool === 'eraser'
                    ? 'bg-rose-500 text-white'
                    : 'text-[var(--lk-text)] hover:bg-white dark:hover:bg-slate-800'
                }`}
              >
                <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
              </button>

              <span className="mx-0.5 h-4 w-px bg-slate-200 dark:bg-slate-700" aria-hidden="true" />

              <button
                type="button"
                disabled={!canUndo}
                title={t.gameUndoBtn}
                aria-label={t.gameUndoBtn}
                onClick={handleUndo}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--lk-text)] hover:bg-white dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
              >
                <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>

              <button
                type="button"
                title={t.gameClearBtn}
                aria-label={t.gameClearBtn}
                onClick={() => {
                  onPlayTap();
                  initCanvasContent();
                  onCanvasCleared?.();
                }}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--lk-text)] hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {extraTopControls}

              {onToggleFullscreen && (
                <button
                  type="button"
                  onClick={onToggleFullscreen}
                  title={isFullscreen ? t.drawExitFullscreenBtn : t.drawFullscreenBtn}
                  aria-label={isFullscreen ? t.drawExitFullscreenBtn : t.drawFullscreenBtn}
                  className={`inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[11px] font-extrabold whitespace-nowrap transition-colors cursor-pointer ${
                    isFullscreen
                      ? 'border-[var(--lk-accent)] bg-[var(--lk-accent)] text-[var(--lk-accent-ink)]'
                      : 'border-slate-200 dark:border-slate-700 bg-[#F8FAFC] dark:bg-[var(--lk-surface-alt)] text-[var(--lk-text)] hover:border-[var(--lk-accent)]'
                  }`}
                >
                  {isFullscreen ? (
                    <Minimize2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <Maximize2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span>{isFullscreen ? t.drawExitFullscreenBtn : t.drawFullscreenBtn}</span>
                </button>
              )}
            </div>
          </div>

          {/* Row 2: Line Colors (لون الخط) */}
          <div className="flex items-center gap-1.5 overflow-x-auto border-t border-slate-100 dark:border-slate-700/70 pt-1.5 pb-0.5 px-0.5">
            <span className="shrink-0 text-[11px] font-extrabold text-[var(--lk-muted)] pe-1">
              {t.drawStrokeColorLabel}
            </span>

            {DRAW_COLOR_PALETTE.map((swatch) => {
              const active =
                selectedHex.toLowerCase() === swatch.hex.toLowerCase() && tool !== 'eraser';
              const isWhite = swatch.id === 'white';
              const label =
                uiLanguage === 'ar'
                  ? swatch.nameAr
                  : uiLanguage === 'fr'
                    ? swatch.nameFr
                    : swatch.name;
              return (
                <button
                  key={swatch.id}
                  type="button"
                  title={`${swatch.name} (${label})`}
                  aria-label={`${swatch.name} (${label})`}
                  onClick={() => {
                    setSelectedHex(swatch.hex);
                    if (tool === 'eraser') setTool('brush');
                    onSpeak(swatch.name);
                  }}
                  className={`h-6 w-6 shrink-0 rounded-full border transition-transform cursor-pointer ${
                    active
                      ? 'scale-115 border-slate-900 dark:border-white ring-2 ring-[var(--lk-accent)] ring-offset-1'
                      : isWhite
                        ? 'border-slate-300 dark:border-slate-500 hover:scale-110'
                        : 'border-slate-900/15 hover:scale-110'
                  }`}
                  style={{ backgroundColor: swatch.hex }}
                />
              );
            })}

            {/* Custom Line Color Picker (full-hit overlay input works reliably in Android WebView) */}
            <label
              title={t.drawCustomColorLabel}
              aria-label={t.drawCustomColorLabel}
              className={`relative flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full border transition-transform cursor-pointer ${
                !isPresetColor && tool !== 'eraser'
                  ? 'scale-115 border-slate-900 dark:border-white ring-2 ring-[var(--lk-accent)] ring-offset-1'
                  : 'border-slate-300 dark:border-slate-600 hover:scale-110'
              }`}
              style={{
                background:
                  !isPresetColor && tool !== 'eraser'
                    ? selectedHex
                    : 'conic-gradient(#ef4444, #facc15, #22c55e, #06b6d4, #3b82f6, #a855f7, #ef4444)',
              }}
            >
              <Palette
                className={`h-3 w-3 pointer-events-none drop-shadow-xs ${
                  customLight && tool !== 'eraser' ? 'text-slate-900' : 'text-white'
                }`}
                aria-hidden="true"
              />
              <input
                type="color"
                value={selectedHex}
                aria-label={t.drawCustomColorLabel}
                onChange={(e) => {
                  setSelectedHex(e.target.value);
                  if (tool === 'eraser') setTool('brush');
                }}
                className="absolute inset-0 h-full w-full opacity-0 cursor-pointer"
              />
            </label>
          </div>

          {/* Row 3: Stroke Size (حجم الخط) */}
          {tool !== 'fill' && (
            <div className="flex items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-700/70 pt-1.5">
              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  className="inline-block rounded-full border border-slate-400/70 dark:border-white/40 shrink-0"
                  style={{
                    width: previewDotSize,
                    height: previewDotSize,
                    backgroundColor: tool === 'eraser' ? '#f43f5e' : selectedHex,
                  }}
                />
                <span className="text-[11px] font-extrabold text-[var(--lk-muted)]">
                  {t.drawStrokeSizeLabel}
                </span>
              </div>

              <div className="flex items-center gap-1">
                {BRUSH_SIZE_PRESETS.map((sz) => {
                  const dotPx = Math.max(4, Math.min(14, Math.round(sz * 0.45)));
                  const active = brushSize === sz;
                  return (
                    <button
                      key={sz}
                      type="button"
                      title={`${t.drawStrokeSizeLabel}: ${sz}px`}
                      aria-label={`${t.drawStrokeSizeLabel} ${sz}`}
                      onClick={() => {
                        onPlayTap();
                        setBrushSize(sz);
                      }}
                      className={`flex h-6 w-6 items-center justify-center rounded-full border transition-colors cursor-pointer ${
                        active
                          ? 'border-[var(--lk-accent)] bg-[var(--lk-accent-soft)]'
                          : 'border-transparent hover:bg-[var(--lk-surface-alt)]'
                      }`}
                    >
                      <span
                        className="block rounded-full bg-[var(--lk-text)]"
                        style={{ width: dotPx, height: dotPx }}
                      />
                    </button>
                  );
                })}
              </div>

              <input
                type="range"
                min={2}
                max={36}
                value={brushSize}
                aria-label={t.drawStrokeSizeLabel}
                onChange={(e) => setBrushSize(Number(e.target.value))}
                className="w-20 sm:w-28 accent-[var(--lk-accent)] cursor-pointer"
              />

              <span className="w-8 text-end font-mono-tabular text-[11px] font-bold text-[var(--lk-text)]">
                {brushSize}px
              </span>
            </div>
          )}
        </div>

        {/* Full Drawing Paper Stage Below */}
        <div
          ref={stageRef}
          className="relative flex-1 min-h-[160px] sm:min-h-[220px] w-full overflow-hidden rounded-2xl border border-slate-200/90 dark:border-slate-700 bg-white shadow-xs"
        >
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishStroke}
            onPointerCancel={finishStroke}
            onLostPointerCapture={finishStroke}
            className="block h-full w-full touch-none cursor-crosshair select-none"
          />
        </div>
      </div>
    );
  }
);

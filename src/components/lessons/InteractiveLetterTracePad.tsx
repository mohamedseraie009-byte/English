import { Check, Eraser, Eye, EyeOff, PenTool, Undo2, Volume2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TranslationDictionary } from '../../i18n/translations';
import { speechService } from '../../services/speechService';
import type { HandwritingPractice, UiLanguage } from '../../types/curriculum';
import { LtrText } from '../common/LtrText';

interface InteractiveLetterTracePadProps {
  handwritingPractice: HandwritingPractice;
  uiLanguage: UiLanguage;
  onSpeak: (text: string) => void;
  onPlayTap: () => void;
  onPlaySuccess: () => void;
  t: TranslationDictionary;
}

const TRACE_INK_COLORS = [
  { id: 'blue', hex: '#2563EB', label: 'Blue Ink' },
  { id: 'emerald', hex: '#059669', label: 'Green Ink' },
  { id: 'purple', hex: '#7C3AED', label: 'Purple Ink' },
  { id: 'red', hex: '#DC2626', label: 'Red Ink' },
  { id: 'black', hex: '#0F172A', label: 'Black Ink' },
] as const;

const PEN_WIDTH_PRESETS = [
  { id: 'fine', baseWidth: 4.5 },
  { id: 'medium', baseWidth: 7.5 },
  { id: 'bold', baseWidth: 11.5 },
] as const;

export function InteractiveLetterTracePad({
  handwritingPractice,
  uiLanguage,
  onSpeak,
  onPlayTap,
  onPlaySuccess,
  t,
}: InteractiveLetterTracePadProps) {
  const letters = handwritingPractice.letters;
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [showGuide, setShowGuide] = useState(true);
  const [inkHex, setInkHex] = useState<string>(TRACE_INK_COLORS[0].hex);
  const [penBaseWidth, setPenBaseWidth] = useState<number>(PEN_WIDTH_PRESETS[1].baseWidth);
  const [hasStroke, setHasStroke] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [practicedLetters, setPracticedLetters] = useState<string[]>([]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const historyRef = useRef<HTMLCanvasElement[]>([]);
  const hasStrokeRef = useRef(false);
  const isDrawingRef = useRef(false);
  const pendingResizeRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const activeInkRef = useRef<string>(TRACE_INK_COLORS[0].hex);
  const activeStrokeWidthRef = useRef<number>(7.5);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const lastMidRef = useRef<{ x: number; y: number } | null>(null);
  const cachedRectRef = useRef<DOMRect | null>(null);
  const dprRef = useRef(1);

  const applyTraceStyle = useCallback((ctx: CanvasRenderingContext2D, color: string, width: number) => {
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
  }, []);

  const safeIdx = Math.min(selectedIdx, Math.max(0, letters.length - 1));
  const activeLetter = letters[safeIdx] ?? 'a';

  useEffect(() => {
    setSelectedIdx(0);
    setPracticedLetters([]);
    hasStrokeRef.current = false;
    setHasStroke(false);
    setCanUndo(false);
    historyRef.current = [];
  }, [handwritingPractice]);

  const clearPad = useCallback(() => {
    isDrawingRef.current = false;
    activePointerIdRef.current = null;
    lastPointRef.current = null;
    lastMidRef.current = null;
    cachedRectRef.current = null;
    historyRef.current = [];
    hasStrokeRef.current = false;

    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
    setHasStroke(false);
    setCanUndo(false);
  }, []);

  useEffect(() => {
    clearPad();
  }, [activeLetter, clearPad]);

  // Keep canvas backing resolution crisp across HiDPI screens & orientation shifts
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
      if (rect.width < 40 || rect.height < 40) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      dprRef.current = dpr;
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);
      if (canvas.width === targetW && canvas.height === targetH) return;

      let prevSnap: HTMLCanvasElement | null = null;
      if (hasStrokeRef.current && canvas.width > 0 && canvas.height > 0) {
        prevSnap = document.createElement('canvas');
        prevSnap.width = canvas.width;
        prevSnap.height = canvas.height;
        prevSnap.getContext('2d')?.drawImage(canvas, 0, 0);
      }

      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (ctx && prevSnap) {
        ctx.clearRect(0, 0, targetW, targetH);
        const fit = Math.min(targetW / prevSnap.width, targetH / prevSnap.height);
        const dw = prevSnap.width * fit;
        const dh = prevSnap.height * fit;
        ctx.drawImage(prevSnap, (targetW - dw) / 2, (targetH - dh) / 2, dw, dh);
      }
    };

    syncCanvasSize();
    const ro = new ResizeObserver(syncCanvasSize);
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);

  const pushUndoSnapshot = useCallback(() => {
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

  const handleUndo = useCallback(() => {
    if (historyRef.current.length === 0) return;
    onPlayTap();
    isDrawingRef.current = false;
    activePointerIdRef.current = null;
    lastPointRef.current = null;
    lastMidRef.current = null;

    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const last = historyRef.current[historyRef.current.length - 1];
    historyRef.current = historyRef.current.slice(0, -1);

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const fit = Math.min(canvas.width / last.width, canvas.height / last.height);
    const dw = last.width * fit;
    const dh = last.height * fit;
    ctx.drawImage(last, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);

    const remaining = historyRef.current.length > 0;
    hasStrokeRef.current = remaining;
    setHasStroke(remaining);
    setCanUndo(remaining);
  }, [onPlayTap]);

  const toCanvasPoint = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    const rect = cachedRectRef.current ?? canvas?.getBoundingClientRect();
    if (!canvas || !rect || rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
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
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    cachedRectRef.current = canvas.getBoundingClientRect();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture error
    }

    pushUndoSnapshot();
    const pt = toCanvasPoint(e.clientX, e.clientY);
    isDrawingRef.current = true;
    activePointerIdRef.current = e.pointerId;
    hasStrokeRef.current = true;
    lastPointRef.current = pt;
    lastMidRef.current = pt;

    const strokeWidth = penBaseWidth * dprRef.current;
    activeInkRef.current = inkHex;
    activeStrokeWidthRef.current = strokeWidth;
    applyTraceStyle(ctx, inkHex, strokeWidth);

    ctx.beginPath();
    ctx.arc(pt.x, pt.y, strokeWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    setHasStroke(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !lastPointRef.current || !lastMidRef.current) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;

    applyTraceStyle(ctx, activeInkRef.current, activeStrokeWidthRef.current);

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
        x: (lastPointRef.current.x + pt.x) / 2,
        y: (lastPointRef.current.y + pt.y) / 2,
      };
      ctx.quadraticCurveTo(lastPointRef.current.x, lastPointRef.current.y, mid.x, mid.y);
      lastPointRef.current = pt;
      lastMidRef.current = mid;
    }

    ctx.stroke();
  };

  const finishStroke = (e?: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    if (e && activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
      return;
    }

    const ctx = canvasRef.current?.getContext('2d');
    if (ctx && lastPointRef.current && lastMidRef.current) {
      applyTraceStyle(ctx, activeInkRef.current, activeStrokeWidthRef.current);
      ctx.beginPath();
      ctx.moveTo(lastMidRef.current.x, lastMidRef.current.y);
      ctx.lineTo(lastPointRef.current.x, lastPointRef.current.y);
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
    lastPointRef.current = null;
    lastMidRef.current = null;
    cachedRectRef.current = null;

    if (pendingResizeRef.current) {
      pendingResizeRef.current = false;
      const stage = stageRef.current;
      const canvas = canvasRef.current;
      const currentCtx = canvas?.getContext('2d');
      if (stage && canvas && currentCtx) {
        const rect = stage.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        dprRef.current = dpr;
        const targetW = Math.round(rect.width * dpr);
        const targetH = Math.round(rect.height * dpr);
        if (rect.width >= 40 && rect.height >= 40 && (canvas.width !== targetW || canvas.height !== targetH)) {
          const snap = document.createElement('canvas');
          snap.width = canvas.width;
          snap.height = canvas.height;
          snap.getContext('2d')?.drawImage(canvas, 0, 0);
          canvas.width = targetW;
          canvas.height = targetH;
          currentCtx.clearRect(0, 0, targetW, targetH);
          const fit = Math.min(targetW / snap.width, targetH / snap.height);
          const dw = snap.width * fit;
          const dh = snap.height * fit;
          currentCtx.drawImage(snap, (targetW - dw) / 2, (targetH - dh) / 2, dw, dh);
        }
      }
    }
  };

  const handleMarkPracticed = () => {
    if (!practicedLetters.includes(activeLetter)) {
      setPracticedLetters((prev) => [...prev, activeLetter]);
    }
    onPlaySuccess();
    if (safeIdx + 1 < letters.length) {
      const nextIdx = safeIdx + 1;
      setSelectedIdx(nextIdx);
      onSpeak(letters[nextIdx]);
    }
  };

  const familyTitle =
    uiLanguage === 'ar' && handwritingPractice.strokeFamilyNameAr
      ? handwritingPractice.strokeFamilyNameAr
      : handwritingPractice.strokeFamilyName;

  return (
    <div className="rounded-3xl border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-[var(--lk-surface)] p-4 sm:p-5 shadow-[0_2px_0_0_rgba(148,163,184,0.16)] space-y-3.5">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2 text-sm font-extrabold text-[var(--lk-text)]">
            <PenTool className="h-4 w-4 shrink-0 text-[#2563EB] dark:text-sky-400" aria-hidden="true" />
            <span>{t.handwritingTraceTitle}</span>
          </div>
          <p className="text-xs font-semibold text-[var(--lk-muted)]">{familyTitle}</p>
        </div>

        <button
          type="button"
          onClick={() => {
            onPlayTap();
            onSpeak(activeLetter);
          }}
          aria-label={`${t.listenBtn}: ${activeLetter}`}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#EBF3FF] text-[#2563EB] hover:bg-[#DBEAFE] dark:bg-sky-950/60 dark:text-sky-400 cursor-pointer"
        >
          <Volume2 className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <p className="text-xs text-[var(--lk-muted)]">{t.handwritingTapLetterHint}</p>

      {/* Letter Selector Row */}
      <div className="flex flex-wrap items-center gap-1.5" dir="ltr">
        {letters.map((letter, idx) => {
          const active = idx === safeIdx;
          const done = practicedLetters.includes(letter);
          return (
            <button
              key={`${letter}-${idx}`}
              type="button"
              onClick={() => {
                onPlayTap();
                setSelectedIdx(idx);
                onSpeak(letter);
              }}
              className={`relative inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border px-3 text-base font-extrabold transition-all cursor-pointer ${
                active
                  ? 'border-[#2563EB] bg-[#2563EB] text-white shadow-xs'
                  : done
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                    : 'border-slate-200 dark:border-slate-700 bg-[#F8FAFC] dark:bg-[var(--lk-surface-alt)] text-[var(--lk-text)] hover:border-[#2563EB]'
              }`}
            >
              <span>{letter}</span>
              {done && !active && (
                <Check className="ms-1 h-3 w-3 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              )}
            </button>
          );
        })}
      </div>

      {/* 4-Line English Copybook Paper (always crisp cream-white paper so all ink colors including black stay vivid in dark mode) */}
      <div
        ref={stageRef}
        dir="ltr"
        className="relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-600 bg-[#FFFDF7] shadow-inner select-none"
      >
        {/* Lined Ruling Overlay (Ascender / x-height / Baseline / Descender) */}
        <svg
          viewBox="0 0 420 180"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <line x1="0" y1="30" x2="420" y2="30" stroke="#94A3B8" strokeWidth="1" strokeOpacity="0.6" />
          <line
            x1="0"
            y1="72"
            x2="420"
            y2="72"
            stroke="#3B82F6"
            strokeWidth="1.25"
            strokeDasharray="6 5"
            strokeOpacity="0.72"
          />
          <line x1="0" y1="126" x2="420" y2="126" stroke="#2563EB" strokeWidth="1.75" strokeOpacity="0.75" />
          <line x1="0" y1="158" x2="420" y2="158" stroke="#94A3B8" strokeWidth="1" strokeOpacity="0.6" />
        </svg>

        {/* Faint Script Ghost Letter Guide */}
        {showGuide && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex items-center justify-center font-sans text-[112px] font-bold leading-none text-slate-400/50"
          >
            {activeLetter}
          </div>
        )}

        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          onLostPointerCapture={finishStroke}
          className="relative z-10 block h-44 w-full touch-none cursor-crosshair"
        />
      </div>

      {/* Controls: Ink Color + Pen Size + Guide Toggle + Undo + Clear + Practiced */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {TRACE_INK_COLORS.map((c) => {
            const active = inkHex === c.hex;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  onPlayTap();
                  setInkHex(c.hex);
                }}
                aria-label={c.label}
                title={c.label}
                className={`h-7 w-7 rounded-full border-2 transition-transform cursor-pointer ${
                  active
                    ? 'scale-110 border-slate-900 dark:border-white ring-2 ring-[var(--lk-accent)] ring-offset-1'
                    : 'border-slate-300 dark:border-slate-500 hover:scale-105'
                }`}
                style={{ backgroundColor: c.hex }}
              />
            );
          })}

          <span className="mx-0.5 h-5 w-px bg-slate-200 dark:bg-slate-700" aria-hidden="true" />

          {/* Pen Width Presets */}
          <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-[#F8FAFC] dark:bg-[var(--lk-surface-alt)] px-1.5 py-1">
            {PEN_WIDTH_PRESETS.map((preset) => {
              const dotPx = Math.round(preset.baseWidth * 1.1);
              const active = penBaseWidth === preset.baseWidth;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    onPlayTap();
                    setPenBaseWidth(preset.baseWidth);
                  }}
                  aria-label={`${t.drawStrokeSizeLabel} ${preset.id}`}
                  title={t.drawStrokeSizeLabel}
                  className={`flex h-6 w-6 items-center justify-center rounded-full transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--lk-accent-soft)] ring-1 ring-[var(--lk-accent)]'
                      : 'hover:bg-slate-200/60 dark:hover:bg-slate-700/60'
                  }`}
                >
                  <span
                    className="block rounded-full border border-slate-400/50 dark:border-white/30"
                    style={{ width: dotPx, height: dotPx, backgroundColor: inkHex }}
                  />
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => {
              onPlayTap();
              setShowGuide((prev) => !prev);
            }}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-[#F8FAFC] dark:bg-[var(--lk-surface-alt)] px-2.5 py-1 text-[11px] font-bold text-[var(--lk-text)] whitespace-nowrap cursor-pointer"
          >
            {showGuide ? (
              <Eye className="h-3.5 w-3.5 text-[#2563EB] dark:text-sky-400" aria-hidden="true" />
            ) : (
              <EyeOff className="h-3.5 w-3.5 text-[var(--lk-muted)]" aria-hidden="true" />
            )}
            <span>{t.handwritingGuideLabel}</span>
          </button>

          <button
            type="button"
            disabled={!canUndo}
            onClick={handleUndo}
            aria-label={t.gameUndoBtn}
            title={t.gameUndoBtn}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-[#F8FAFC] dark:bg-[var(--lk-surface-alt)] px-2.5 py-1 text-[11px] font-bold text-[var(--lk-text)] disabled:opacity-35 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.gameUndoBtn}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onPlayTap();
              clearPad();
            }}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-[#F8FAFC] dark:bg-[var(--lk-surface-alt)] px-2.5 py-1 text-[11px] font-bold text-[var(--lk-text)] whitespace-nowrap cursor-pointer"
          >
            <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.handwritingClearBtn}</span>
          </button>
        </div>

        <button
          type="button"
          disabled={!hasStroke && !practicedLetters.includes(activeLetter)}
          onClick={handleMarkPracticed}
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[#10B981] hover:bg-[#059669] disabled:opacity-45 px-3 py-1.5 text-xs font-extrabold text-white whitespace-nowrap transition-colors cursor-pointer disabled:cursor-not-allowed"
        >
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.handwritingPracticedBtn}</span>
        </button>
      </div>

      {/* Optional Sample Words from Textbook */}
      {handwritingPractice.sampleWords && handwritingPractice.sampleWords.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 dark:border-slate-700/70 pt-2.5">
          {handwritingPractice.sampleWords.map((word) => (
            <button
              key={word}
              type="button"
              onClick={() => onSpeak(word)}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-[#F8FAFC] dark:bg-[var(--lk-surface-alt)] px-2.5 py-1 text-xs font-bold text-[var(--lk-text)] hover:border-[#2563EB] cursor-pointer"
            >
              <Volume2 className="h-3 w-3 text-[#2563EB] dark:text-sky-400" aria-hidden="true" />
              <LtrText>{word}</LtrText>
            </button>
          ))}
        </div>
      )}

      {handwritingPractice.guideNote && (
        <LtrText as="p" className="text-[11px] leading-relaxed text-[var(--lk-muted)]">
          {handwritingPractice.guideNote}
        </LtrText>
      )}
    </div>
  );
}

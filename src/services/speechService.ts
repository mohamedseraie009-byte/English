import type { SpeechAccent } from '../types/curriculum';

interface SpeechRecognitionConstructor {
  new (): SpeechRecognitionInstance;
}

interface SpeechRecognitionInstance extends EventTarget {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  onresult: ((event: SpeechRecognitionResultEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}

interface SpeechRecognitionResultEvent {
  results: {
    [index: number]: {
      [index: number]: {
        transcript: string;
      };
    };
  };
}

interface AndroidSpeechBridgeApi {
  isTtsAvailable?: () => boolean;
  isSttAvailable?: () => boolean;
  speak?: (text: string, accent: string, rate: number) => void;
  stopSpeaking?: () => void;
  startListening?: (accent: string) => void;
  stopListening?: () => void;
  playFallbackTone?: (kind: string) => void;
}

type SpeechWindow = Window & {
  webkitAudioContext?: typeof AudioContext;
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
  AndroidSpeechBridge?: AndroidSpeechBridgeApi;
  __linguakidsOnNativeSttResult?: (transcript: string) => void;
  __linguakidsOnNativeSttError?: (reason: string) => void;
  __linguakidsOnNativeSttEnd?: () => void;
};

let sharedAudioCtx: AudioContext | null = null;
let ttsUnlocked = false;
let gestureHookAttached = false;

function getAndroidBridge(): AndroidSpeechBridgeApi | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as SpeechWindow).AndroidSpeechBridge;
  return bridge && typeof bridge === 'object' ? bridge : null;
}

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const win = window as SpeechWindow;
    const AudioCtx = window.AudioContext || win.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function ensureFirstGestureAudioUnlock(): void {
  if (typeof window === 'undefined' || gestureHookAttached) return;
  gestureHookAttached = true;

  const handleFirstGesture = () => {
    speechService.unlockTts();
    window.removeEventListener('pointerdown', handleFirstGesture, true);
    window.removeEventListener('touchstart', handleFirstGesture, true);
    window.removeEventListener('keydown', handleFirstGesture, true);
  };

  window.addEventListener('pointerdown', handleFirstGesture, { capture: true, passive: true });
  window.addEventListener('touchstart', handleFirstGesture, { capture: true, passive: true });
  window.addEventListener('keydown', handleFirstGesture, { capture: true, passive: true });
}

ensureFirstGestureAudioUnlock();

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as SpeechWindow;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function pickBestVoice(accent: SpeechAccent): SpeechSynthesisVoice | undefined {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return undefined;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return undefined;
  const normalized = accent.toLowerCase();
  return (
    voices.find((v) => v.lang.toLowerCase() === normalized) ??
    voices.find((v) => v.lang.toLowerCase().startsWith(normalized.slice(0, 2)))
  );
}

function triggerOscillatorChime(ctx: AudioContext, kind: 'tap' | 'success'): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = kind === 'success' ? 'triangle' : 'sine';
  const now = ctx.currentTime;

  if (kind === 'success') {
    osc.frequency.setValueAtTime(523.25, now);
    osc.frequency.exponentialRampToValueAtTime(783.99, now + 0.14);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.25);
  } else {
    osc.frequency.setValueAtTime(587.33, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.16);
  }
}

export const speechService = {
  isTtsSupported(): boolean {
    const bridge = getAndroidBridge();
    if (bridge?.speak && (!bridge.isTtsAvailable || bridge.isTtsAvailable())) {
      return true;
    }
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  },

  isSttSupported(): boolean {
    const bridge = getAndroidBridge();
    if (bridge?.startListening && (!bridge.isSttAvailable || bridge.isSttAvailable())) {
      return true;
    }
    return Boolean(getSpeechRecognitionCtor());
  },

  unlockTts(): void {
    getSharedAudioContext();
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      if (!ttsUnlocked) {
        const primer = new SpeechSynthesisUtterance(' ');
        primer.volume = 0;
        primer.rate = 2;
        window.speechSynthesis.speak(primer);
        ttsUnlocked = true;
      }
    } catch {
      // Ignore browser speech unlock errors gracefully
    }
  },

  speak(text: string, accent: SpeechAccent = 'en-GB', rate = 0.92): void {
    const cleanText = text.trim();
    if (!cleanText) return;

    const bridge = getAndroidBridge();
    if (bridge?.speak) {
      try {
        bridge.speak(cleanText, accent, rate);
        ttsUnlocked = true;
        return;
      } catch {
        // Fall through to Web Speech API if bridge fails unexpectedly
      }
    }

    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(cleanText);
      utterance.lang = accent;
      utterance.rate = rate;
      utterance.pitch = 1.05;
      utterance.volume = 1;

      const matchingVoice = pickBestVoice(accent);
      if (matchingVoice) {
        utterance.voice = matchingVoice;
      }

      window.speechSynthesis.speak(utterance);
      ttsUnlocked = true;
    } catch {
      // Ignore browser speech synthesis playback errors gracefully
    }
  },

  stopSpeaking(): void {
    const bridge = getAndroidBridge();
    if (bridge?.stopSpeaking) {
      try {
        bridge.stopSpeaking();
      } catch {
        // Ignore
      }
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  },

  playChime(enabled: boolean, kind: 'tap' | 'success' = 'tap'): void {
    if (!enabled) return;
    const bridge = getAndroidBridge();
    const ctx = getSharedAudioContext();
    if (!ctx) {
      try {
        bridge?.playFallbackTone?.(kind);
      } catch {
        // Ignore
      }
      return;
    }

    try {
      if (ctx.state === 'suspended') {
        void ctx
          .resume()
          .then(() => {
            if (ctx.state === 'running') {
              triggerOscillatorChime(ctx, kind);
            } else {
              bridge?.playFallbackTone?.(kind);
            }
          })
          .catch(() => {
            bridge?.playFallbackTone?.(kind);
          });
        return;
      }
      triggerOscillatorChime(ctx, kind);
    } catch {
      try {
        bridge?.playFallbackTone?.(kind);
      } catch {
        // Ignore Web Audio restriction errors
      }
    }
  },

  listenOnce(
    accent: SpeechAccent,
    onTranscript: (transcript: string) => void,
    onError: (reason: string) => void,
    onEnd?: () => void
  ): () => void {
    const bridge = getAndroidBridge();
    if (bridge?.startListening && typeof window !== 'undefined') {
      const win = window as SpeechWindow;
      let finished = false;
      const cleanupCallbacks = () => {
        delete win.__linguakidsOnNativeSttResult;
        delete win.__linguakidsOnNativeSttError;
        delete win.__linguakidsOnNativeSttEnd;
      };
      const complete = () => {
        if (finished) return;
        finished = true;
        cleanupCallbacks();
        onEnd?.();
      };

      win.__linguakidsOnNativeSttResult = (transcript: string) => {
        const clean = typeof transcript === 'string' ? transcript.trim() : '';
        if (clean) {
          onTranscript(clean);
        }
      };
      win.__linguakidsOnNativeSttError = (reason: string) => {
        onError(reason || 'microphone_error');
      };
      win.__linguakidsOnNativeSttEnd = () => {
        complete();
      };

      try {
        bridge.startListening(accent);
      } catch {
        onError('Unable to start microphone capture.');
        complete();
      }

      return () => {
        try {
          bridge.stopListening?.();
        } catch {
          // Ignore
        }
        complete();
      };
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      onError('Speech recognition is not supported in this browser.');
      onEnd?.();
      return () => {};
    }

    const recognition = new Ctor();
    recognition.lang = accent;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim() ?? '';
      if (transcript) {
        onTranscript(transcript);
      }
    };

    recognition.onerror = (event) => {
      onError(event.error || 'microphone_error');
    };

    recognition.onend = () => {
      onEnd?.();
    };

    try {
      recognition.start();
    } catch {
      onError('Unable to start microphone capture.');
      onEnd?.();
    }

    return () => {
      try {
        recognition.stop();
      } catch {
        // Ignore
      }
    };
  },
};

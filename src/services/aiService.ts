import type { TutorLessonContext, TutorTeachingMode } from '../constants/tutorPrompts';
import type { LevelId, SpeechAccent } from '../types/curriculum';
import {
  analyzeLocalDrawing,
  enhanceLocalDrawing,
  generateLocalTutorReply,
} from './localFreeAiEngine';

export interface TutorChatRequest {
  levelId: LevelId;
  message: string;
  scenarioContext?: string;
  learnerName?: string;
  allowedWords?: string[];
  arabicSupportLevel?: 'always' | 'when_needed' | 'minimal';
  teachingMode?: TutorTeachingMode;
  speechAccent?: SpeechAccent;
  lessonContext?: TutorLessonContext;
  history?: Array<{ role: 'user' | 'model'; text: string }>;
}

export interface TutorChatResponse {
  reply: string;
  recastCorrection?: string;
  grammarNote?: string;
  arabicTip?: string;
  suggestedReplies?: string[];
  model?: string;
}

export interface VisionAnalyzeRequest {
  levelId: LevelId;
  mode: 'guided_color' | 'free_draw' | 'describe_picture';
  imageBase64: string;
  mimeType?: 'image/png' | 'image/jpeg';
  targetPrompt?: string;
  userDescription?: string;
  learnerName?: string;
  arabicSupportLevel?: 'always' | 'when_needed' | 'minimal';
}

export interface VisionAnalyzeResponse {
  identifiedWord: string;
  simpleSentence: string;
  encouragement: string;
  grammarTip?: string;
  arabicHint?: string;
  score?: number;
}

export interface VisionEnhanceRequest {
  levelId: LevelId;
  imageBase64: string;
  mimeType?: 'image/png' | 'image/jpeg';
  learnerName?: string;
  creativeStyle?: 'storybook' | 'cartoon' | 'space' | 'nature';
}

export interface VisionEnhanceResponse {
  title: string;
  englishSentence: string;
  arabicNote?: string;
  svgArtwork: string;
}

export interface ServerHealthStatus {
  ok: boolean;
  model: string;
  aiConfigured: boolean;
}

export interface AiModelOption {
  id: string;
  displayName: string;
  tier?: 'free' | 'paid';
}

export interface ModelsListResponse {
  ok: boolean;
  models: AiModelOption[];
  defaultModel: string;
  source: 'live' | 'curated' | 'fallback';
  aiConfigured: boolean;
}

export interface MonthlyAiUsage {
  monthKey: string;
  count: number;
}

export type AiErrorCode =
  | 'OFFLINE'
  | 'SERVER_NOT_CONFIGURED'
  | 'AI_UNAVAILABLE'
  | 'QUOTA_EXCEEDED'
  | 'NETWORK_ERROR'
  | 'REQUEST_FAILED';

export class OfflineOrAiError extends Error {
  code: AiErrorCode;

  constructor(code: AiErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export type AiEngineMode = 'auto' | 'local_free' | 'cloud';

const RAW_API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() ?? '';
const API_BASE_STORAGE_KEY = 'linguakids_api_base_url';
const AI_ENGINE_MODE_STORAGE_KEY = 'linguakids_ai_engine_mode';
const SELECTED_MODEL_STORAGE_KEY = 'linguakids_selected_model';
const CACHED_MODELS_STORAGE_KEY = 'linguakids_cached_models';
const MONTHLY_USAGE_STORAGE_KEY = 'linguakids_monthly_ai_usage';

export const DEFAULT_AI_MODEL = 'gemini-4-hydrogen';
export const FALLBACK_AI_MODELS: AiModelOption[] = [
  // Free tier (Flash & Flash-Lite)
  { id: 'gemini-4-hydrogen', displayName: 'Gemini 4 Flash', tier: 'free' },
  { id: 'gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash Lite', tier: 'free' },
  { id: 'gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', tier: 'free' },
  { id: 'gemini-3.7-flash', displayName: 'Gemini 3.7 Flash', tier: 'free' },
  { id: 'gemini-3.6-flash', displayName: 'Gemini 3.6 Flash', tier: 'free' },
  { id: 'gemini-3.5-flash', displayName: 'Gemini 3.5 Flash', tier: 'free' },
  { id: 'gemini-3.1-flash-lite', displayName: 'Gemini 3.1 Flash Lite', tier: 'free' },
  { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', tier: 'free' },
  { id: 'gemini-2.5-flash-lite', displayName: 'Gemini 2.5 Flash-Lite', tier: 'free' },
  // Paid tier (Pro & Advanced Reasoning)
  { id: 'gemini-4-neon', displayName: 'Gemini 4 Pro (Neon)', tier: 'paid' },
  { id: 'gemini-4-carbon', displayName: 'Gemini 4 Carbon', tier: 'paid' },
  { id: 'gemini-4-argon', displayName: 'Gemini 4 Argon', tier: 'paid' },
  { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', tier: 'paid' },
];

export function inferClientModelTier(model: AiModelOption): 'free' | 'paid' {
  if (model.tier === 'free' || model.tier === 'paid') return model.tier;
  const known = FALLBACK_AI_MODELS.find((m) => m.id === model.id);
  if (known?.tier) return known.tier;
  return /(pro|neon|carbon|argon|ultra)/i.test(model.id) ? 'paid' : 'free';
}

export function mergeWithKnownModels(models: AiModelOption[]): AiModelOption[] {
  const byId = new Map<string, AiModelOption>();
  for (const base of FALLBACK_AI_MODELS) {
    byId.set(base.id, base);
  }
  for (const item of models) {
    if (!item || typeof item.id !== 'string' || !item.id.trim()) continue;
    const cleanId = item.id.trim();
    const existing = byId.get(cleanId);
    byId.set(cleanId, {
      id: cleanId,
      displayName: item.displayName?.trim() || existing?.displayName || cleanId,
      tier: item.tier === 'free' || item.tier === 'paid' ? item.tier : existing?.tier ?? inferClientModelTier(item),
    });
  }
  return Array.from(byId.values());
}

export function getCurrentMonthKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function getStoredAiEngineMode(): AiEngineMode {
  if (typeof window === 'undefined') return 'auto';
  try {
    const val = window.localStorage.getItem(AI_ENGINE_MODE_STORAGE_KEY)?.trim();
    if (val === 'local_free' || val === 'cloud' || val === 'auto') return val;
  } catch {
    // Ignore storage errors
  }
  return 'auto';
}

export function setStoredAiEngineMode(mode: AiEngineMode): AiEngineMode {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(AI_ENGINE_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage errors
    }
  }
  return mode;
}

export function getStoredSelectedModel(): string {
  if (typeof window === 'undefined') return DEFAULT_AI_MODEL;
  try {
    const val = window.localStorage.getItem(SELECTED_MODEL_STORAGE_KEY)?.trim();
    return val || DEFAULT_AI_MODEL;
  } catch {
    return DEFAULT_AI_MODEL;
  }
}

export function setStoredSelectedModel(modelId: string): string {
  const clean = modelId.trim() || DEFAULT_AI_MODEL;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SELECTED_MODEL_STORAGE_KEY, clean);
    } catch {
      // Ignore storage restrictions
    }
  }
  return clean;
}

export function getStoredCachedModels(): AiModelOption[] {
  if (typeof window === 'undefined') return FALLBACK_AI_MODELS;
  try {
    const raw = window.localStorage.getItem(CACHED_MODELS_STORAGE_KEY);
    if (!raw) return FALLBACK_AI_MODELS;
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.length > 0) {
      const valid = parsed.filter(
        (m): m is AiModelOption =>
          Boolean(m) &&
          typeof m === 'object' &&
          typeof (m as { id?: unknown }).id === 'string' &&
          typeof (m as { displayName?: unknown }).displayName === 'string'
      );
      if (valid.length > 0) return mergeWithKnownModels(valid);
    }
  } catch {
    // Ignore parse errors
  }
  return FALLBACK_AI_MODELS;
}

function saveCachedModels(models: AiModelOption[]): void {
  if (typeof window === 'undefined' || models.length === 0) return;
  try {
    window.localStorage.setItem(CACHED_MODELS_STORAGE_KEY, JSON.stringify(mergeWithKnownModels(models)));
  } catch {
    // Ignore storage restrictions
  }
}

export function getMonthlyAiUsage(): MonthlyAiUsage {
  const monthKey = getCurrentMonthKey();
  if (typeof window === 'undefined') return { monthKey, count: 0 };
  try {
    const raw = window.localStorage.getItem(MONTHLY_USAGE_STORAGE_KEY);
    if (!raw) return { monthKey, count: 0 };
    const parsed = JSON.parse(raw) as Partial<MonthlyAiUsage>;
    if (parsed.monthKey === monthKey && typeof parsed.count === 'number' && parsed.count >= 0) {
      return { monthKey, count: Math.floor(parsed.count) };
    }
  } catch {
    // Ignore storage errors
  }
  return { monthKey, count: 0 };
}

export function incrementMonthlyAiUsage(): MonthlyAiUsage {
  const current = getMonthlyAiUsage();
  const next: MonthlyAiUsage = {
    monthKey: current.monthKey,
    count: current.count + 1,
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(MONTHLY_USAGE_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage restrictions
    }
  }
  return next;
}

export function resetMonthlyAiUsage(): MonthlyAiUsage {
  const next: MonthlyAiUsage = {
    monthKey: getCurrentMonthKey(),
    count: 0,
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(MONTHLY_USAGE_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage restrictions
    }
  }
  return next;
}

export function normalizeApiBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';

  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(candidate)) {
    const isLocalHost =
      /^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})(:\d+)?(\/|$)/i.test(
        candidate
      );
    candidate = `${isLocalHost ? 'http://' : 'https://'}${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return '';
    }
    const host = parsed.hostname;
    const isValidHost =
      host === 'localhost' ||
      host.includes('.') ||
      /^(\d{1,3}\.){3}\d{1,3}$/.test(host);
    if (!isValidHost) {
      return '';
    }
    let cleanPath = parsed.pathname.replace(/\/+$/, '');
    cleanPath = cleanPath.replace(/\/api$/i, '');
    return `${parsed.origin}${cleanPath}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

const DEFAULT_API_BASE = normalizeApiBaseUrl(RAW_API_BASE);

export function getStoredApiBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    return normalizeApiBaseUrl(window.localStorage.getItem(API_BASE_STORAGE_KEY) ?? '');
  } catch {
    return '';
  }
}

export function getEffectiveApiBaseUrl(): string {
  return getStoredApiBaseUrl() || DEFAULT_API_BASE;
}

export function setStoredApiBaseUrl(rawUrl: string): { ok: boolean; normalized: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem(API_BASE_STORAGE_KEY);
      } catch {
        // Ignore storage restrictions
      }
    }
    return { ok: true, normalized: '' };
  }

  const normalized = normalizeApiBaseUrl(trimmed);
  if (!normalized) {
    return { ok: false, normalized: '' };
  }

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(API_BASE_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage restrictions
    }
  }
  return { ok: true, normalized };
}

export function buildApiUrl(route: string): string {
  const normalizedRoute = route.startsWith('/') ? route : `/${route}`;
  const base = getEffectiveApiBaseUrl();
  return base ? `${base}${normalizedRoute}` : normalizedRoute;
}

function classifyErrorCode(status: number, errorField?: unknown): AiErrorCode {
  if (status === 503 || errorField === 'AI_UNAVAILABLE') return 'AI_UNAVAILABLE';
  if (status === 429 || errorField === 'QUOTA_EXCEEDED') return 'QUOTA_EXCEEDED';
  return 'REQUEST_FAILED';
}

export function isNativeWebViewWithoutApiBase(): boolean {
  if (getEffectiveApiBaseUrl() || typeof window === 'undefined') return false;
  const win = window as { Capacitor?: { isNativePlatform?: () => boolean } };
  if (typeof win.Capacitor?.isNativePlatform === 'function') {
    try {
      if (win.Capacitor.isNativePlatform()) {
        return true;
      }
    } catch {
      // Fall back to origin inspection
    }
  }
  const { protocol, hostname, port } = window.location;
  const isCapacitorOrigin =
    protocol === 'capacitor:' ||
    protocol === 'ionic:' ||
    (protocol === 'https:' && hostname === 'localhost' && !port) ||
    (protocol === 'http:' && hostname === 'localhost' && !port);
  return isCapacitorOrigin;
}

export function isUsingBuiltInFreeAi(isOnline?: boolean): boolean {
  const mode = getStoredAiEngineMode();
  if (mode === 'local_free') return true;
  if (mode === 'cloud') return false;
  const onlineNow =
    typeof isOnline === 'boolean'
      ? isOnline
      : typeof navigator === 'undefined'
        ? true
        : navigator.onLine;
  return !onlineNow || isNativeWebViewWithoutApiBase();
}

export function canRunAiAnytime(isOnline?: boolean): boolean {
  return getStoredAiEngineMode() !== 'cloud' || Boolean(isOnline);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 24000
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    window.clearTimeout(timer);
  }
}

async function readJsonPayload<T>(res: Response): Promise<(Partial<T> & { error?: string; message?: string }) | null> {
  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return null;
  }
  try {
    return (await res.json()) as Partial<T> & { error?: string; message?: string };
  } catch {
    return null;
  }
}

export const aiService = {
  async checkHealth(): Promise<ServerHealthStatus> {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return { ok: false, model: 'offline', aiConfigured: false };
    }
    if (isNativeWebViewWithoutApiBase()) {
      return { ok: false, model: 'standalone-apk', aiConfigured: false };
    }
    try {
      const res = await fetchWithTimeout(buildApiUrl('/api/health'), {}, 12000);
      if (!res.ok) {
        return { ok: false, model: 'unreachable', aiConfigured: false };
      }
      const data = await readJsonPayload<ServerHealthStatus>(res);
      if (!data || typeof data.ok !== 'boolean') {
        return { ok: false, model: 'unreachable', aiConfigured: false };
      }
      if (data.ok && !data.aiConfigured) {
        return { ok: true, model: data.model || 'server-no-key', aiConfigured: false };
      }
      return data as ServerHealthStatus;
    } catch {
      return { ok: false, model: 'unreachable', aiConfigured: false };
    }
  },

  async listModels(): Promise<ModelsListResponse> {
    const cached = getStoredCachedModels();
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return {
        ok: false,
        models: cached,
        defaultModel: getStoredSelectedModel(),
        source: 'fallback',
        aiConfigured: false,
      };
    }
    if (isNativeWebViewWithoutApiBase()) {
      return {
        ok: false,
        models: cached,
        defaultModel: getStoredSelectedModel(),
        source: 'fallback',
        aiConfigured: false,
      };
    }
    try {
      const res = await fetchWithTimeout(buildApiUrl('/api/models'), {}, 12000);
      if (!res.ok) {
        return {
          ok: false,
          models: cached,
          defaultModel: getStoredSelectedModel(),
          source: 'fallback',
          aiConfigured: false,
        };
      }
      const data = await readJsonPayload<ModelsListResponse>(res);
      if (!data || !Array.isArray(data.models) || data.models.length === 0) {
        return {
          ok: false,
          models: cached,
          defaultModel: getStoredSelectedModel(),
          source: 'fallback',
          aiConfigured: false,
        };
      }
      saveCachedModels(data.models);
      return {
        ...(data as ModelsListResponse),
        models: mergeWithKnownModels(data.models),
      };
    } catch {
      return {
        ok: false,
        models: cached,
        defaultModel: getStoredSelectedModel(),
        source: 'fallback',
        aiConfigured: false,
      };
    }
  },

  async sendTutorMessage(payload: TutorChatRequest): Promise<TutorChatResponse> {
    const mode = getStoredAiEngineMode();
    const offline = typeof navigator !== 'undefined' && !navigator.onLine;

    if (mode === 'local_free' || (mode === 'auto' && (offline || isNativeWebViewWithoutApiBase()))) {
      const localRes = await generateLocalTutorReply(payload);
      incrementMonthlyAiUsage();
      return localRes;
    }

    if (offline) {
      throw new OfflineOrAiError(
        'OFFLINE',
        'You are currently offline. AI tutor chat resumes automatically when you reconnect.'
      );
    }
    if (isNativeWebViewWithoutApiBase()) {
      throw new OfflineOrAiError(
        'SERVER_NOT_CONFIGURED',
        'No AI backend server URL is configured for this APK yet. Add the hosted server URL in Settings.'
      );
    }

    let res: Response;
    try {
      res = await fetchWithTimeout(
        buildApiUrl('/api/tutor/chat'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...payload,
            model: getStoredSelectedModel(),
          }),
        },
        28000
      );
    } catch {
      if (mode === 'auto') {
        const fallbackRes = await generateLocalTutorReply(payload);
        incrementMonthlyAiUsage();
        return fallbackRes;
      }
      throw new OfflineOrAiError(
        'NETWORK_ERROR',
        'Could not reach the AI server. Check your internet connection or server URL in Settings.'
      );
    }

    const data = await readJsonPayload<TutorChatResponse>(res);
    if (!data) {
      if (mode === 'auto') {
        const fallbackRes = await generateLocalTutorReply(payload);
        incrementMonthlyAiUsage();
        return fallbackRes;
      }
      throw new OfflineOrAiError(
        res.status === 503 ? 'AI_UNAVAILABLE' : 'NETWORK_ERROR',
        'AI server response was invalid or unreachable.'
      );
    }

    if (!res.ok) {
      const errCode = classifyErrorCode(res.status, data?.error);
      if (mode === 'auto' && (errCode === 'AI_UNAVAILABLE' || errCode === 'QUOTA_EXCEEDED' || res.status >= 500)) {
        const fallbackRes = await generateLocalTutorReply(payload);
        incrementMonthlyAiUsage();
        return fallbackRes;
      }
      throw new OfflineOrAiError(
        errCode,
        typeof data?.message === 'string' ? data.message : 'Unable to reach AI tutor right now.'
      );
    }

    incrementMonthlyAiUsage();
    return data as TutorChatResponse;
  },

  async analyzeDrawing(params: VisionAnalyzeRequest): Promise<VisionAnalyzeResponse> {
    const mode = getStoredAiEngineMode();
    const offline = typeof navigator !== 'undefined' && !navigator.onLine;

    if (mode === 'local_free' || (mode === 'auto' && (offline || isNativeWebViewWithoutApiBase()))) {
      const localRes = await analyzeLocalDrawing(params);
      incrementMonthlyAiUsage();
      return localRes;
    }

    if (offline) {
      throw new OfflineOrAiError(
        'OFFLINE',
        'You are offline. Drawing canvas still works locally, and AI recognition needs an internet connection.'
      );
    }
    if (isNativeWebViewWithoutApiBase()) {
      throw new OfflineOrAiError(
        'SERVER_NOT_CONFIGURED',
        'No AI backend server URL is configured for this APK yet. Add the hosted server URL in Settings.'
      );
    }

    let res: Response;
    try {
      res = await fetchWithTimeout(
        buildApiUrl('/api/vision/analyze'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...params,
            model: getStoredSelectedModel(),
          }),
        },
        28000
      );
    } catch {
      if (mode === 'auto') {
        const fallbackRes = await analyzeLocalDrawing(params);
        incrementMonthlyAiUsage();
        return fallbackRes;
      }
      throw new OfflineOrAiError(
        'NETWORK_ERROR',
        'Could not reach the AI server. Check your internet connection or server URL in Settings.'
      );
    }

    const data = await readJsonPayload<VisionAnalyzeResponse>(res);
    if (!data) {
      if (mode === 'auto') {
        const fallbackRes = await analyzeLocalDrawing(params);
        incrementMonthlyAiUsage();
        return fallbackRes;
      }
      throw new OfflineOrAiError(
        res.status === 503 ? 'AI_UNAVAILABLE' : 'NETWORK_ERROR',
        'AI drawing recognition server was unreachable.'
      );
    }

    if (!res.ok) {
      const errCode = classifyErrorCode(res.status, data?.error);
      if (mode === 'auto' && (errCode === 'AI_UNAVAILABLE' || errCode === 'QUOTA_EXCEEDED' || res.status >= 500)) {
        const fallbackRes = await analyzeLocalDrawing(params);
        incrementMonthlyAiUsage();
        return fallbackRes;
      }
      throw new OfflineOrAiError(
        errCode,
        typeof data?.message === 'string' ? data.message : 'Unable to analyze image right now.'
      );
    }

    incrementMonthlyAiUsage();
    return data as VisionAnalyzeResponse;
  },

  async enhanceDrawing(params: VisionEnhanceRequest): Promise<VisionEnhanceResponse> {
    const mode = getStoredAiEngineMode();
    const offline = typeof navigator !== 'undefined' && !navigator.onLine;

    if (mode === 'local_free' || (mode === 'auto' && (offline || isNativeWebViewWithoutApiBase()))) {
      const localRes = await enhanceLocalDrawing(params);
      incrementMonthlyAiUsage();
      return localRes;
    }

    if (offline) {
      throw new OfflineOrAiError(
        'OFFLINE',
        'You are offline. Drawing canvas still works locally, and AI creative redraw needs an internet connection.'
      );
    }
    if (isNativeWebViewWithoutApiBase()) {
      throw new OfflineOrAiError(
        'SERVER_NOT_CONFIGURED',
        'No AI backend server URL is configured for this APK yet. Add the hosted server URL in Settings.'
      );
    }

    let res: Response;
    try {
      res = await fetchWithTimeout(
        buildApiUrl('/api/vision/enhance'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...params,
            model: getStoredSelectedModel(),
          }),
        },
        28000
      );
    } catch {
      if (mode === 'auto') {
        const fallbackRes = await enhanceLocalDrawing(params);
        incrementMonthlyAiUsage();
        return fallbackRes;
      }
      throw new OfflineOrAiError(
        'NETWORK_ERROR',
        'Could not reach the AI server. Check your internet connection or server URL in Settings.'
      );
    }

    const data = await readJsonPayload<VisionEnhanceResponse>(res);
    if (!data) {
      if (mode === 'auto') {
        const fallbackRes = await enhanceLocalDrawing(params);
        incrementMonthlyAiUsage();
        return fallbackRes;
      }
      throw new OfflineOrAiError(
        res.status === 503 ? 'AI_UNAVAILABLE' : 'NETWORK_ERROR',
        'AI creative redraw server was unreachable.'
      );
    }

    if (!res.ok) {
      const errCode = classifyErrorCode(res.status, data?.error);
      if (mode === 'auto' && (errCode === 'AI_UNAVAILABLE' || errCode === 'QUOTA_EXCEEDED' || res.status >= 500)) {
        const fallbackRes = await enhanceLocalDrawing(params);
        incrementMonthlyAiUsage();
        return fallbackRes;
      }
      throw new OfflineOrAiError(
        errCode,
        typeof data?.message === 'string' ? data.message : 'Unable to creatively redraw right now.'
      );
    }

    incrementMonthlyAiUsage();
    return data as VisionEnhanceResponse;
  },
};

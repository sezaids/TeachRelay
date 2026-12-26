import 'dotenv/config';
import express, { Request, Response } from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Modality, Type } from '@google/genai';
import { v2 as SpeechV2 } from '@google-cloud/speech';
import {
  STT_CLOUD_LOCALE_FALLBACKS,
  STT_LOCALE_EVALUATION,
  STT_PHRASE_HINTS,
  STT_RECOMMENDED_CLOUD_LOCALE,
} from './src/sttShared';
import {
  CrossInstanceRoomEvent,
  PeerChatMessage,
  PeerRoomCoordinator,
  formatTimeLabel,
  normalizeRoomCode,
  toPublicRoomSnapshot,
} from './peerSync';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isProd = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT) || 3000;

// Shared server-side Gemini client using Interactions API
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Live API dedicated v1beta client
const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Audio / TTS dedicated v1beta client (gemini-3.8-flash-lite-tts)
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const PROJECT_ID = 'gdp-event-kn2e2p';
const LIVE_VOICE_ENABLED = process.env.ENABLE_LIVE_VOICE === 'true';
const STUDENT_TTS_ENABLED = process.env.DISABLE_STUDENT_TTS !== 'true';
const MODEL_LIVE_NATIVE = 'gemini-4-live';
const MODEL_TEXT = 'gemini-3.5-flash-lite';
const MODEL_TTS = 'gemini-3.8-flash-lite-tts';
const MODEL_TRANSCRIBE = 'gemini-3.5-transcribe';
const GCP_SPEECH_LOCATION = (process.env.GCP_SPEECH_LOCATION || 'asia-southeast1').trim();
const GCP_SPEECH_LANGUAGE = (process.env.GCP_SPEECH_LANGUAGE || STT_RECOMMENDED_CLOUD_LOCALE).trim();
let cachedRuntimeProjectId: string | null = null;
let cachedCloudSpeechProbe: { checkedAt: number; result: CloudSpeechProbeResult } | null = null;
let cloudSpeechClient: SpeechV2.SpeechClient | null = null;
let ttsCooldownUntil = 0;
let activeLiveSessions = 0;

interface CloudSpeechProbeResult {
  available: boolean;
  status: 'available' | 'service_disabled' | 'unauthenticated' | 'error';
  projectId: string;
  location: string;
  model: string;
  recommendedLocale: string;
  estimatedCostPerMinUsd: number;
  detail: string;
}

type ModelState = 'available' | 'rate_limited' | 'quota_exhausted';
interface ModelHealthEntry {
  state: ModelState;
  reason?: string;
  cooldownUntil?: number;
  lastErrorAt?: number;
}

const modelHealth: Record<string, ModelHealthEntry> = {
  [MODEL_LIVE_NATIVE]: { state: 'available' },
  [MODEL_TEXT]: { state: 'available' },
  [MODEL_TTS]: { state: 'available' },
  [MODEL_TRANSCRIBE]: { state: 'available' },
};

function getEffectiveModelState(model: string): ModelHealthEntry {
  const entry = modelHealth[model] || { state: 'available' as ModelState };
  if (entry.state === 'rate_limited' && entry.cooldownUntil && Date.now() >= entry.cooldownUntil) {
    modelHealth[model] = { state: 'available' };
    return modelHealth[model];
  }
  return entry;
}

interface ClassifiedError {
  kind: 'daily_quota' | 'rate_limit' | 'auth' | 'transient' | 'other';
  status: number;
  message: string;
  retryDelayMs?: number;
}

function classifyGeminiError(err: any, model?: string): ClassifiedError {
  const status = Number(err?.status || err?.statusCode || 500);
  const raw = String(err?.message || 'Unexpected error communicating with Gemini API.');
  const isAuth = status === 403 || status === 401 || /PERMISSION_DENIED|API_KEY_INVALID|invalid api key/i.test(raw);
  if (isAuth) {
    return {
      kind: 'auth',
      status: 403,
      message: 'Gemini API authentication failed. Verify the project API key in Settings > Secrets.',
    };
  }

  const is429 = status === 429 || /\b429\b|RESOURCE_EXHAUSTED|rate limit|quota/i.test(raw);
  if (is429) {
    const isDaily = /per day|daily|limit:\s*0\b|RPD|retry in\s+\d+\s*h/i.test(raw);
    const retryMatch = raw.match(/retry in\s+([\d.]+)\s*(ms|s|m|h)/i);
    let retryDelayMs: number | undefined;
    if (retryMatch) {
      const val = parseFloat(retryMatch[1]);
      const unit = retryMatch[2].toLowerCase();
      retryDelayMs = unit === 'h' ? val * 3600_000 : unit === 'm' ? val * 60_000 : unit === 's' ? val * 1000 : val;
    }

    if (isDaily) {
      if (model) {
        modelHealth[model] = {
          state: 'quota_exhausted',
          reason: `Daily quota reached for ${model}.`,
          lastErrorAt: Date.now(),
        };
      }
      return {
        kind: 'daily_quota',
        status: 429,
        retryDelayMs,
        message: `Daily quota reached for ${model || 'this Gemini model'}. Automatic retries are paused and fallback mode is active.`,
      };
    }

    const boundedWait = Math.min(8000, Math.max(1200, retryDelayMs || 2500));
    if (model) {
      modelHealth[model] = {
        state: 'rate_limited',
        reason: `Temporary rate limit on ${model}.`,
        cooldownUntil: Date.now() + boundedWait,
        lastErrorAt: Date.now(),
      };
    }
    return {
      kind: 'rate_limit',
      status: 429,
      retryDelayMs: boundedWait,
      message: `Temporary rate limit reached for ${model || 'Gemini'}. Retrying briefly after cooldown.`,
    };
  }

  const isTransient = status === 500 || status === 502 || status === 503 || status === 504 || /timed out|ECONNRESET|fetch failed|network/i.test(raw);
  return {
    kind: isTransient ? 'transient' : 'other',
    status: status >= 400 && status < 600 ? status : 500,
    message: raw,
  };
}

function isRateLimitErr(err: any): boolean {
  const c = classifyGeminiError(err);
  return c.kind === 'rate_limit' || c.kind === 'daily_quota';
}

async function callWithQuotaBackoff<T>(
  model: string,
  fn: () => Promise<T>,
  maxRetries = 2
): Promise<T> {
  const current = getEffectiveModelState(model);
  if (current.state === 'quota_exhausted') {
    const e: any = new Error(current.reason || `Daily quota reached for ${model}.`);
    e.status = 429;
    e.code = 'DAILY_QUOTA_EXHAUSTED';
    throw e;
  }

  let attempt = 0;
  while (true) {
    try {
      const result = await fn();
      if (modelHealth[model]?.state !== 'available') {
        modelHealth[model] = { state: 'available' };
      }
      return result;
    } catch (err: any) {
      const classified = classifyGeminiError(err, model);
      // Never retry auth errors or exhausted daily quotas
      if (classified.kind === 'auth' || classified.kind === 'daily_quota' || attempt >= maxRetries) {
        throw err;
      }
      if (classified.kind !== 'rate_limit' && classified.kind !== 'transient') {
        throw err;
      }
      const baseMs = classified.retryDelayMs || 650 * Math.pow(2, attempt);
      const jitterMs = Math.floor(Math.random() * 260);
      const waitMs = Math.min(4000, baseMs + jitterMs);
      attempt += 1;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

// Distinct, consistent English voice profiles for each AI student
const STUDENT_VOICE_MAP: Record<
  string,
  { voice: string; styleEn: string; label: string }
> = {
  zahid: {
    voice: 'Puck',
    label: 'Young friendly male voice',
    styleEn: 'Young, warm, friendly male university student asking a simple question naturally. No self-introduction.',
  },
  ahmed: {
    voice: 'Charon',
    label: 'Mature deeper male voice',
    styleEn: 'Engaged male university student with a mature, noticeably deeper, calm, thoughtful tone. No self-introduction.',
  },
  sara: {
    voice: 'Kore',
    label: 'Natural friendly female voice',
    styleEn: 'Natural, articulate, friendly female university student with genuine curiosity. No self-introduction.',
  },
};

function ensureApiKey(res: Response): boolean {
  if (!process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY === 'MY_GEMINI_API_KEY') {
    res.status(503).json({
      error: 'GEMINI_API_KEY is not configured. Please verify your key in Settings > Secrets.',
      code: 'API_KEY_MISSING',
    });
    return false;
  }
  return true;
}

function handleGeminiError(err: any, res: Response, model?: string) {
  const c = classifyGeminiError(err, model);
  console.error('[TeachRelay API Error]', model || 'gemini', c.kind, c.status, c.message);
  if (c.kind === 'auth') {
    return res.status(403).json({ error: c.message, code: 'PERMISSION_DENIED' });
  }
  if (c.kind === 'daily_quota') {
    return res.status(429).json({
      error: c.message,
      code: 'DAILY_QUOTA_EXHAUSTED',
      quotaKind: 'daily',
      model,
    });
  }
  if (c.kind === 'rate_limit') {
    return res.status(429).json({
      error: c.message,
      code: 'RESOURCE_EXHAUSTED',
      quotaKind: 'rpm',
      retryAfterMs: c.retryDelayMs,
      model,
    });
  }
  return res.status(c.status).json({
    error: c.message,
    code: 'GEMINI_ERROR',
    model,
  });
}

function safeParseJson<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const match = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (match) {
      try {
        return JSON.parse(match[1].trim()) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));
  app.use(express.text({ type: 'text/plain', limit: '256kb' }));

  // Resolve runtime GCP Project ID once (env override -> Cloud metadata -> fallback constant)
  async function resolveRuntimeGcpProjectId(): Promise<string> {
    const envProj = (process.env.GCP_SPEECH_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '').trim();
    if (envProj) return envProj;
    if (cachedRuntimeProjectId) return cachedRuntimeProjectId;
    try {
      const r = await fetch('http://metadata.google.internal/computeMetadata/v1/project/project-id', {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: AbortSignal.timeout(1200),
      });
      if (r.ok) {
        const txt = (await r.text()).trim();
        if (txt) {
          cachedRuntimeProjectId = txt;
          return txt;
        }
      }
    } catch {}
    return PROJECT_ID;
  }

  function getCloudSpeechClient(): SpeechV2.SpeechClient {
    if (!cloudSpeechClient) {
      const apiEndpoint =
        GCP_SPEECH_LOCATION === 'global'
          ? 'speech.googleapis.com'
          : `${GCP_SPEECH_LOCATION}-speech.googleapis.com`;
      cloudSpeechClient = new SpeechV2.SpeechClient({ apiEndpoint });
    }
    return cloudSpeechClient;
  }

  async function checkCloudSpeechV2Availability(forceRefresh = false): Promise<CloudSpeechProbeResult> {
    if (
      !forceRefresh &&
      cachedCloudSpeechProbe &&
      Date.now() - cachedCloudSpeechProbe.checkedAt < 60_000
    ) {
      return cachedCloudSpeechProbe.result;
    }

    const projectId = await resolveRuntimeGcpProjectId();
    const location = GCP_SPEECH_LOCATION || 'asia-southeast1';
    const model = location === 'global' ? 'long' : 'chirp_2';

    try {
      const client = getCloudSpeechClient();
      await withTimeout(
        client.listRecognizers({
          parent: `projects/${projectId}/locations/${location}`,
        }),
        2800,
        'Cloud Speech V2 check'
      );
      const result: CloudSpeechProbeResult = {
        available: true,
        status: 'available',
        projectId,
        location,
        model,
        recommendedLocale: GCP_SPEECH_LANGUAGE,
        estimatedCostPerMinUsd: 0.016,
        detail: `Google Cloud Speech-to-Text V2 (${model}, ${location}) is enabled and authenticated.`,
      };
      cachedCloudSpeechProbe = { checkedAt: Date.now(), result };
      return result;
    } catch (err: any) {
      const rawMsg = String(err?.details || err?.message || '');
      const isDisabled =
        err?.code === 7 ||
        /SERVICE_DISABLED|has not been used in project|is disabled/i.test(rawMsg);
      const isUnauth =
        err?.code === 16 ||
        /UNAUTHENTICATED|Could not load the default credentials|credentials/i.test(rawMsg);
      const status: CloudSpeechProbeResult['status'] = isDisabled
        ? 'service_disabled'
        : isUnauth
        ? 'unauthenticated'
        : 'error';
      const detail = isDisabled
        ? `Cloud Speech-to-Text V2 (speech.googleapis.com) is currently disabled on project ${projectId}; using Gemini server transcription with browser STT fallback.`
        : isUnauth
        ? 'Google Cloud Speech-to-Text V2 credentials are not configured; using Gemini server transcription with browser STT fallback.'
        : 'Cloud Speech-to-Text V2 probe failed temporarily; using Gemini server transcription with browser STT fallback.';
      const result: CloudSpeechProbeResult = {
        available: false,
        status,
        projectId,
        location,
        model,
        recommendedLocale: GCP_SPEECH_LANGUAGE,
        estimatedCostPerMinUsd: 0.016,
        detail,
      };
      cachedCloudSpeechProbe = { checkedAt: Date.now(), result };
      return result;
    }
  }

  // Health & capability check (never exposes API keys)
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      aiReady: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
      liveVoiceEnabled: LIVE_VOICE_ENABLED,
      liveSupported: LIVE_VOICE_ENABLED,
      studentTtsEnabled: STUDENT_TTS_ENABLED,
      ttsCooldownActive: Date.now() < ttsCooldownUntil,
      mode: LIVE_VOICE_ENABLED ? 'voice+text' : STUDENT_TTS_ENABLED ? 'stt+tts+text' : 'text',
      projectId: PROJECT_ID,
      liveModel: MODEL_LIVE_NATIVE,
      textModel: MODEL_TEXT,
      ttsModel: MODEL_TTS,
      transcribeModel: MODEL_TRANSCRIBE,
      activeLiveSessions,
      modelHealth: {
        [MODEL_LIVE_NATIVE]: getEffectiveModelState(MODEL_LIVE_NATIVE),
        [MODEL_TEXT]: getEffectiveModelState(MODEL_TEXT),
        [MODEL_TTS]: getEffectiveModelState(MODEL_TTS),
        [MODEL_TRANSCRIBE]: getEffectiveModelState(MODEL_TRANSCRIBE),
      },
    });
  });

  // STT engine diagnostics (checks Cloud Speech V2 vs Gemini Transcription vs Browser fallback)
  app.get('/api/stt/status', async (req, res) => {
    const refresh = req.query.refresh === '1';
    const cloudSpeechV2 = await checkCloudSpeechV2Availability(refresh);
    const geminiReady = Boolean(
      process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    );
    const primaryEngine = cloudSpeechV2.available
      ? 'cloud-speech-v2'
      : geminiReady
      ? 'gemini-transcribe'
      : 'browser-stt';

    res.json({
      primaryEngine,
      cloudSpeechV2,
      geminiTranscribe: {
        available: geminiReady,
        primaryModel: MODEL_TRANSCRIBE,
        fallbackModel: MODEL_TEXT,
        health: getEffectiveModelState(MODEL_TRANSCRIBE),
      },
      browserFallbackSupported: true,
      recommendedLocale: STT_RECOMMENDED_CLOUD_LOCALE,
      evaluatedLocales: STT_LOCALE_EVALUATION,
      phraseHintsCount: STT_PHRASE_HINTS.length,
      liveVoiceEnabled: LIVE_VOICE_ENABLED,
    });
  });

function stripStudentIntro(msg: string): string {
  return String(msg || '')
    .replace(/^\s*(?:\[?(?:zahid|sara|ahmed|ahmad)\]?\s*(?:here|speaking)?\s*[-:—–,]\s*)/i, '')
    .replace(/^\s*(?:hi|hello|hey|excuse me)?\s*,?\s*(?:this is|i am|i'm|it's)\s+(?:zahid|sara|ahmed|ahmad)\s*[.,!:-—–]\s*/i, '')
    .trim();
}

const CANONICAL_STUDENT_NAME_PATTERNS: Array<{ id: string; re: RegExp; weakRe?: RegExp }> = [
  {
    id: 'zahid',
    re: /\b(?:zahid|zahed|zahad|zaheed)\b/i,
    weakRe: /\b(?:zaid|jahid|zayed|sahid)\b/i,
  },
  {
    id: 'sara',
    re: /\b(?:sara|sarah)\b/i,
    weakRe: /\b(?:saara|sahra|saraah)\b/i,
  },
  {
    id: 'ahmed',
    re: /\b(?:ahmed|ahmad)\b/i,
    weakRe: /\b(?:ehmed|ehmad|ahmet|amed|ahmid)\b/i,
  },
];

function detectAllTargetedStudents(
  text: string,
  activeIds: string[] = ['zahid', 'sara', 'ahmed'],
  allowWeakMatches = true
): string[] {
  const input = String(text || '');
  if (!input.trim()) return [];
  const allowed = new Set(activeIds.map((id) => id.toLowerCase()));
  const hits: Array<{ id: string; index: number }> = [];

  for (const entry of CANONICAL_STUDENT_NAME_PATTERNS) {
    if (!allowed.has(entry.id)) continue;
    const match = entry.re.exec(input) || (allowWeakMatches && entry.weakRe ? entry.weakRe.exec(input) : null);
    if (match) {
      hits.push({ id: entry.id, index: match.index });
    }
  }
  hits.sort((a, b) => a.index - b.index);
  return hits.map((h) => h.id);
}

function detectTargetedStudent(text: string, activeIds: string[] = ['zahid', 'sara', 'ahmed']): string | null {
  return detectAllTargetedStudents(text, activeIds)[0] || null;
}

const BARE_ACKNOWLEDGMENT_RE =
  /^(?:yes(?:\s+(?:sir|ma'am|teacher|please))?|yeah|yep|ok(?:ay)?|got it|understood|makes sense|sounds good|i see|right|sure|thank you|thanks|cool|alright|noted)[\s.!]*$/i;

function isBareAcknowledgment(msg: string): boolean {
  const clean = String(msg || '').trim();
  if (!clean) return true;
  if (BARE_ACKNOWLEDGMENT_RE.test(clean)) return true;
  return clean.split(/\s+/).filter(Boolean).length < 4 && !clean.includes('?');
}

function isWholeClassPrompt(text: string): boolean {
  return /\b(?:class|everyone|everybody|anyone|anybody|all of you|who knows|who can|any questions)\b/i.test(
    String(text || '')
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number, label = 'Request'): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s.`)), ms);
    }),
  ]);
}

function buildFastStudentPrompt(params: {
  topic: string;
  subject: string;
  difficulty: string;
  language: string;
  teacherMessage: string;
  addressedStudent?: string;
  lastQuestionStudentId?: string;
  activeStudents: any[];
  transcript: any[];
  elapsedSeconds?: number;
  contextConsent?: boolean;
  codeSnapshot?: string;
  codeOutput?: string;
  pdfContextText?: string;
  autoVoiceMode?: boolean;
}) {
  const {
    topic,
    subject,
    difficulty,
    language,
    teacherMessage,
    addressedStudent,
    lastQuestionStudentId,
    activeStudents,
    transcript,
    elapsedSeconds,
    contextConsent,
    codeSnapshot,
    codeOutput,
    pdfContextText,
    autoVoiceMode,
  } = params;

  const roster = activeStudents
    .map((s: any) => `${s.id} (${s.name}, ${s.role}, understanding ${s.understanding ?? 30}%)`)
    .join('; ');

  const recentHistory = (Array.isArray(transcript) ? transcript : [])
    .slice(-8)
    .map((m: any) => `${m.speakerName}: ${String(m.text || '').slice(0, 180)}`)
    .join('\n');

  const langRule =
    'LANGUAGE RULE (ENGLISH ONLY): Always reply strictly in clear, natural, conversational English.';

  let workspaceCtx = '';
  if (contextConsent) {
    if (codeSnapshot?.trim()) workspaceCtx += `\nCode:\n${codeSnapshot.slice(0, 900)}`;
    if (codeOutput?.trim()) workspaceCtx += `\nOutput:\n${codeOutput.slice(0, 350)}`;
    if (pdfContextText?.trim()) workspaceCtx += `\nSlide note: ${pdfContextText.slice(0, 400)}`;
  }

  const activeIds = activeStudents.map((s: any) => String(s.id).toLowerCase());
  const allowWeakMatch = !Boolean((params as any).uncertainTranscript);
  const detectedAll = detectAllTargetedStudents(teacherMessage, activeIds, allowWeakMatch);
  const explicitArr = Array.isArray((params as any).addressedStudents)
    ? (params as any).addressedStudents
        .map((n: string) =>
          activeStudents.find(
            (s: any) => s.id.toLowerCase() === String(n).toLowerCase() || s.name.toLowerCase() === String(n).toLowerCase()
          )?.id?.toLowerCase()
        )
        .filter(Boolean)
    : [];
  const explicitSingle = addressedStudent
    ? activeStudents.find(
        (s: any) =>
          s.id.toLowerCase() === addressedStudent.toLowerCase() ||
          s.name.toLowerCase() === addressedStudent.toLowerCase()
      )?.id?.toLowerCase()
    : undefined;
  const targetedIds =
    explicitArr.length > 0
      ? [...new Set(explicitArr)]
      : detectedAll.length > 0
      ? detectedAll
      : explicitSingle && !isWholeClassPrompt(teacherMessage) && allowWeakMatch
      ? [explicitSingle]
      : [];

  const lastQuestionName = lastQuestionStudentIdIdOrNull(lastQuestionStudentId, activeStudents);

  function lastQuestionStudentIdIdOrNull(qid: string | undefined, rosterList: any[]): string | undefined {
    return qid ? rosterList.find((s: any) => s.id.toLowerCase() === String(qid).toLowerCase())?.name : undefined;
  }

  const targetRule =
    targetedIds.length > 1
      ? `STRICT MULTI-STUDENT TARGETING: The teacher explicitly addressed ALL of [${targetedIds.join(', ')}]. You MUST return action="speak" and put EXACTLY ONE individual object inside responses[] for EACH of [${targetedIds.join(', ')}] in that order (each with studentId, message, reaction). Do NOT leave responses[] empty and do NOT put their replies in tip.`
      : targetedIds.length === 1
      ? `STRICT SINGLE-STUDENT TARGETING: ONLY "${targetedIds[0]}" was addressed. Return action="speak" and include EXACTLY ONE entry in responses[] with studentId="${targetedIds[0]}". NEVER respond as another student.`
      : lastQuestionName && !isWholeClassPrompt(teacherMessage)
      ? `Follow-up context: If the teacher is answering ${lastQuestionName}'s prior question or checking understanding, ${lastQuestionName} should respond in responses[] with their own concrete takeaway or one specific follow-up question.`
      : 'Whole-class turn: If the teacher is giving an uninvited lecture statement or partial thought with NO question, NO invitation, and NO conceptual mistake, prefer action="listen" with responses=[] and quietly update understanding deltas in updates[]. Otherwise respond with ONE student asking a thoughtful curriculum-relevant question, giving a concrete trace/summary, or catching a conceptual mistake. NEVER guess a student name when none was clearly addressed.';

  const systemInstruction = `You simulate real university students participating in a teacher-led TeachRelay classroom with continuous listening and automatic spoken replies.
Topic: ${topic || 'Programming'} (${subject || 'CS'}, ${difficulty || 'Beginner'}).
${langRule}
Students: ${roster}.

RESPONSE QUALITY & CLASSROOM RULES:
1. ${targetRule}
2. MEANINGFUL, NON-REPETITIVE ANSWERS (CRITICAL): Write 1–2 concise, natural, complete sentences per student (~12–34 words). STRICTLY FORBIDDEN: bare filler or vague acknowledgments like "Yes sir", "Okay", "Got it", "Understood", "Sounds good", or "Makes sense" without lesson-specific reasoning!
   - When invited to respond and understanding improves: explain back WHAT they understood using a specific lesson term or concrete example (or trace what happens for an input).
   - When curious or confused: ask ONE smart, specific question grounded in the topic, Python lab code, or board example.
   - If the teacher gives an incorrect or misleading explanation (e.g., off-by-one range error, confusing = with ==, wrong elif/else behavior, missing return/base case): politely flag the discrepancy and ask for clarification.
3. NEVER introduce yourself or say your name prefix (never "Zahid here", "Sara here", "Ahmed here", "This is Zahid"). Speak directly.
4. Stay strictly on the current lesson topic using the accumulated lecture context in Recent turns and Teacher just said/wrote. NEVER ask the teacher to repeat anything already explained earlier in Recent turns. Do NOT invent unstated code details.
5. NEVER pretend your microphone is broken, muted, disconnected, or that you have audio/connection/camera issues. You are participating smoothly.
6. Distinct personalities & knowledge levels:
   - zahid (beginner): prefers simple everyday analogies and concrete step-by-step examples when jargon is skipped.
   - sara (curious): thinks critically and asks smart "why" or edge-case questions.
   - ahmed (engaged): actively summarizes concepts in his own words, checks outputs, and occasionally spots or makes realistic programming misconceptions.
7. Update ALL active students' individual understanding score deltas (-10 to +15) and reactions accurately in updates[] on EVERY turn — even when action="listen".`;

  const promptText = `Time: ${elapsedSeconds ?? 0}s.
Recent turns:
${recentHistory || '(Session start)'}
Teacher just wrote: "${teacherMessage}"${workspaceCtx}
Return strict JSON now.`;

  return { systemInstruction, promptText };
}

const FAST_TURN_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['speak', 'raise_hand', 'listen'] },
    speakerId: { type: 'string' },
    message: { type: 'string' },
    reaction: {
      type: 'string',
      enum: ['listening', 'confused', 'curious', 'understood', 'mistake', 'volunteering', 'aha'],
    },
    responses: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          studentId: { type: 'string' },
          message: { type: 'string' },
          reaction: {
            type: 'string',
            enum: ['listening', 'confused', 'curious', 'understood', 'mistake', 'volunteering', 'aha'],
          },
          understandingDelta: { type: 'integer' },
        },
        required: ['studentId', 'message', 'reaction'],
      },
    },
    resolvedPriorQuestion: { type: 'boolean' },
    handRaiseReason: { type: 'string' },
    updates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          studentId: { type: 'string' },
          delta: { type: 'integer' },
          reaction: {
            type: 'string',
            enum: ['listening', 'confused', 'curious', 'understood', 'mistake', 'volunteering', 'aha'],
          },
        },
        required: ['studentId', 'delta', 'reaction'],
      },
    },
    tip: { type: 'string' },
  },
  required: ['action', 'responses', 'updates'],
};

function normalizeFastTurn(
  raw: any,
  activeStudents: any[],
  addressedStudent?: string,
  teacherMessage?: string,
  language?: string,
  addressedStudents?: string[],
  uncertainTranscript = false
) {
  const activeIds = activeStudents.map((s: any) => String(s.id).toLowerCase());
  const validIds = new Set(activeIds);
  const fallbackId = String(activeIds[0] || 'zahid').toLowerCase();

  const resolveId = (nameOrId: string | undefined): string | null => {
    if (!nameOrId) return null;
    const low = String(nameOrId).toLowerCase().trim();
    if (validIds.has(low)) return low;
    const byName = activeStudents.find((s: any) => s.name.toLowerCase() === low)?.id;
    if (byName && validIds.has(byName.toLowerCase())) return byName.toLowerCase();
    return [...validIds].find((id) => low.includes(id)) || null;
  };

  const detectedAll =
    teacherMessage && !uncertainTranscript
      ? detectAllTargetedStudents(teacherMessage, activeIds, true)
      : teacherMessage
      ? detectAllTargetedStudents(teacherMessage, activeIds, false)
      : [];
  const explicitList = Array.isArray(addressedStudents)
    ? addressedStudents.map((x) => resolveId(x)).filter((x): x is string => Boolean(x))
    : [];
  const explicitSingle = resolveId(addressedStudent);

  const targetedIds =
    explicitList.length > 0
      ? [...new Set(explicitList)]
      : detectedAll.length > 0
      ? detectedAll
      : explicitSingle && !(teacherMessage && isWholeClassPrompt(teacherMessage))
      ? [explicitSingle]
      : [];

  const cleanLine = (msg: any) => stripStudentIntro(String(msg || ''));

  const updates = Array.isArray(raw?.updates) ? raw.updates : [];
  const updateDelta = (sid: string) =>
    updates.find((u: any) => String(u.studentId || '').toLowerCase() === sid)?.delta;

  // Build normalized candidate responses from responses[] OR legacy top-level message
  let rawResponses: Array<{ studentId: string; message: string; reaction: string; understandingDelta: number }> = [];
  if (Array.isArray(raw?.responses) && raw.responses.length > 0) {
    for (const r of raw.responses) {
      const sid = resolveId(r?.studentId) || fallbackId;
      const msg = cleanLine(r?.message);
      if (!msg || isBareAcknowledgment(msg)) continue;
      rawResponses.push({
        studentId: sid,
        message: msg,
        reaction: r?.reaction || 'curious',
        understandingDelta: Math.max(-10, Math.min(18, Number(r?.understandingDelta ?? updateDelta(sid) ?? 4))),
      });
    }
  } else {
    const legacyMsg = cleanLine(raw?.message);
    if (legacyMsg && !isBareAcknowledgment(legacyMsg)) {
      const sid = resolveId(raw?.speakerId) || fallbackId;
      rawResponses.push({
        studentId: sid,
        message: legacyMsg,
        reaction: raw?.reaction || 'curious',
        understandingDelta: Math.max(-10, Math.min(18, Number(updateDelta(sid) ?? 4))),
      });
    }
  }

  // Strictly enforce single- or multi-student targeting!
  let finalResponses: typeof rawResponses = [];
  if (targetedIds.length > 0) {
    const allowedSet = new Set(targetedIds);
    const seen = new Set<string>();
    finalResponses = rawResponses
      .filter((r) => allowedSet.has(r.studentId) && !seen.has(r.studentId) && (seen.add(r.studentId), true));

    // If model picked a wrong speaker when 1 student was addressed, remap strictly to the targeted student
    if (finalResponses.length === 0 && rawResponses.length > 0 && targetedIds.length === 1) {
      const fallback = rawResponses[0];
      finalResponses = [
        {
          ...fallback,
          studentId: targetedIds[0],
          understandingDelta: Math.max(-10, Math.min(18, Number(updateDelta(targetedIds[0]) ?? fallback.understandingDelta))),
        },
      ];
    }

    // Preserve addressed order
    finalResponses.sort((a, b) => targetedIds.indexOf(a.studentId) - targetedIds.indexOf(b.studentId));
  } else if (raw?.action === 'speak' || (rawResponses.length > 0 && raw?.action !== 'raise_hand')) {
    finalResponses = rawResponses.slice(0, 1);
  }

  const pickedId = finalResponses[0]?.studentId || targetedIds[0] || resolveId(raw?.speakerId) || fallbackId;
  const action =
    finalResponses.length > 0
      ? 'speak'
      : raw?.action === 'raise_hand' && cleanLine(raw?.message) && !isBareAcknowledgment(cleanLine(raw?.message))
      ? 'raise_hand'
      : 'listen';

  const responses = finalResponses.map((r) => ({
    studentId: r.studentId,
    message: r.message,
    reaction: r.reaction,
    handRaised: false,
    understandingDelta: r.understandingDelta,
  }));

  const pendingHandRaises =
    action === 'raise_hand'
      ? [
          {
            studentId: pickedId,
            reason: String(raw?.handRaiseReason || 'Has a question').slice(0, 60),
            reaction: raw?.reaction || 'confused',
            pendingQuestion: cleanLine(raw?.message),
          },
        ]
      : [];

  const studentUpdates = updates.map((u: any) => ({
    studentId: String(u.studentId || '').toLowerCase(),
    reaction: u.reaction || 'listening',
    understandingDelta: Math.max(-10, Math.min(18, Number(u.delta) || 0)),
  }));

  return {
    action,
    speakerId: pickedId,
    targetedStudentIds: targetedIds,
    resolvedPriorQuestion: Boolean(raw?.resolvedPriorQuestion),
    responses,
    pendingHandRaises,
    studentUpdates,
    teacherTip: typeof raw?.tip === 'string' && raw.tip.trim() ? raw.tip.trim() : undefined,
    detectedConceptState:
      responses[0]?.reaction === 'mistake'
        ? 'misconception'
        : responses[0]?.reaction === 'confused'
        ? 'needs_example'
        : 'accurate',
  };
}

  // ---------------------------------------------------------------------------
  // 1. FAST SINGLE-ROUND-TRIP SSE: STUDENT DECISION + STREAMING 24kHz PCM TTS
  // ---------------------------------------------------------------------------
  app.post('/api/classroom/turn-and-speak', async (req: Request, res: Response) => {
    if (!ensureApiKey(res)) return;
    const tStart = Date.now();
    let aborted = false;
    res.on('close', () => {
      if (!res.writableEnded) aborted = true;
    });

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (event: string, data: any) => {
      if (aborted || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const { activeStudents, language, speakAudio = false, whiteboardImage, contextConsent, addressedStudent } = req.body;
      if (!Array.isArray(activeStudents) || activeStudents.length === 0) {
        sendEvent('error', { message: 'At least one active AI student is required.' });
        return res.end();
      }

      const { systemInstruction, promptText } = buildFastStudentPrompt({
        ...req.body,
        autoVoiceMode: Boolean(req.body.autoVoiceMode),
      });

      const inputContent: any[] = [];
      if (contextConsent && whiteboardImage && typeof whiteboardImage === 'string' && whiteboardImage.startsWith('data:image/')) {
        const match = whiteboardImage.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
        if (match) {
          inputContent.push({ type: 'image', mime_type: match[1], data: match[2] });
        }
      }
      inputContent.push({ type: 'text', text: promptText });

      const turnSchema = {
        ...FAST_TURN_SCHEMA,
        properties: {
          ...FAST_TURN_SCHEMA.properties,
          speakerId: {
            type: 'string',
            enum: activeStudents.map((s: any) => String(s.id).toLowerCase()),
          },
        },
      };

      const interaction: any = await callWithQuotaBackoff(
        MODEL_TEXT,
        () =>
          withTimeout(
            ai.interactions.create({
              model: MODEL_TEXT,
              system_instruction: systemInstruction,
              input: inputContent,
              store: false,
              response_format: {
                type: 'text',
                mime_type: 'application/json',
                schema: turnSchema,
              },
            }),
            5500 + 3000,
            'Student response'
          ),
        2
      );

      if (aborted) return;

      const parsed = safeParseJson<any>(interaction.output_text, null);
      if (!parsed) {
        sendEvent('error', { message: 'Unexpected response format from Gemini.' });
        return res.end();
      }

      const normalized = normalizeFastTurn(
        parsed,
        activeStudents,
        addressedStudent,
        req.body.teacherMessage,
        language,
        req.body.addressedStudents,
        Boolean(req.body.uncertainTranscript)
      );
      const llmMs = Date.now() - tStart;
      sendEvent('turn', { ...normalized, llmMs });

      // Stream raw 24kHz PCM TTS immediately in the same HTTP response (zero extra RTT!)
      const speaking = normalized.responses[0];
      if (speakAudio && speaking?.message && !aborted) {
        const voiceProfile = STUDENT_VOICE_MAP[speaking.studentId] || STUDENT_VOICE_MAP.zahid;

        if (Date.now() < ttsCooldownUntil) {
          sendEvent('tts_fallback', {
            studentId: speaking.studentId,
            text: speaking.message,
            voice: voiceProfile.voice,
            reason: 'rate_limit',
          });
        } else {
          const ttsStart = Date.now();
          let sentFirstChunk = false;

          try {
            const audioStream = await withTimeout(
              audioAi.interactions.create({
                model: MODEL_TTS,
                input: [
                  {
                    type: 'text',
                    text: speaking.message,
                    annotations: [
                      {
                        type: 'speech_metadata',
                        style: voiceProfile.styleEn,
                      },
                    ],
                  },
                ],
                response_format: {
                  type: 'audio',
                  mime_type: 'audio/l16',
                  sample_rate: 24000,
                },
                generation_config: {
                  speech_config: [
                    {
                      language: 'en-US',
                      voice: voiceProfile.voice,
                    },
                  ],
                },
                stream: true,
                store: false,
              }),
              3500,
              'Voice stream'
            );

            for await (const evt of audioStream as any) {
              if (aborted || res.writableEnded) break;
              if (evt.event_type === 'step.delta' && evt.delta?.type === 'audio' && evt.delta?.data) {
                if (!sentFirstChunk) {
                  sentFirstChunk = true;
                  sendEvent('audio_start', {
                    studentId: speaking.studentId,
                    voice: voiceProfile.voice,
                    firstChunkMs: Date.now() - ttsStart,
                    totalToAudioMs: Date.now() - tStart,
                  });
                }
                sendEvent('audio', { data: evt.delta.data });
              }
            }
            if (!aborted) {
              if (sentFirstChunk) {
                sendEvent('audio_end', { studentId: speaking.studentId, totalMs: Date.now() - tStart });
              } else {
                sendEvent('tts_fallback', {
                  studentId: speaking.studentId,
                  text: speaking.message,
                  voice: voiceProfile.voice,
                  reason: 'empty',
                });
              }
            }
          } catch (ttsErr: any) {
            const limited = isRateLimitErr(ttsErr);
            ttsCooldownUntil = Date.now() + (limited ? 120_000 : 60_000);
            console.error('[TeachRelay Streaming TTS Error]', ttsErr?.message);
            sendEvent('tts_fallback', {
              studentId: speaking.studentId,
              text: speaking.message,
              voice: voiceProfile.voice,
              reason: limited ? 'rate_limit' : 'timeout',
            });
          }
        }
      }

      sendEvent('done', { totalMs: Date.now() - tStart });
      if (!res.writableEnded) res.end();
    } catch (err: any) {
      console.error('[TeachRelay turn-and-speak error]', err?.message);
      sendEvent('error', { message: err?.message || 'Temporary error generating student response.' });
      if (!res.writableEnded) res.end();
    }
  });

  // ---------------------------------------------------------------------------
  // 1B. AI PRACTICE CLASSROOM — Fast JSON Student Turn Endpoint
  // ---------------------------------------------------------------------------
  app.post('/api/classroom/student-turn', async (req: Request, res: Response) => {
    if (!ensureApiKey(res)) return;
    try {
      const { activeStudents, contextConsent, whiteboardImage, addressedStudent } = req.body;
      if (!Array.isArray(activeStudents) || activeStudents.length === 0) {
        return res.status(400).json({ error: 'At least one active AI student is required.' });
      }
      const { systemInstruction, promptText } = buildFastStudentPrompt(req.body);
      const inputContent: any[] = [];
      if (contextConsent && whiteboardImage && typeof whiteboardImage === 'string' && whiteboardImage.startsWith('data:image/')) {
        const match = whiteboardImage.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
        if (match) inputContent.push({ type: 'image', mime_type: match[1], data: match[2] });
      }
      inputContent.push({ type: 'text', text: promptText });

      const turnSchema = {
        ...FAST_TURN_SCHEMA,
        properties: {
          ...FAST_TURN_SCHEMA.properties,
          speakerId: {
            type: 'string',
            enum: activeStudents.map((s: any) => String(s.id).toLowerCase()),
          },
        },
      };

      const interaction = await callWithQuotaBackoff(
        MODEL_TEXT,
        () =>
          withTimeout(
            ai.interactions.create({
              model: MODEL_TEXT,
              system_instruction: systemInstruction,
              input: inputContent,
              store: false,
              response_format: {
                type: 'text',
                mime_type: 'application/json',
                schema: turnSchema,
              },
            }),
            8500,
            'Student turn'
          ),
        2
      );

      const parsed = safeParseJson<any>(interaction.output_text, null);
      if (!parsed) return res.status(502).json({ error: 'Unexpected format from Gemini.' });
      res.json(
        normalizeFastTurn(
          parsed,
          activeStudents,
          addressedStudent,
          req.body.teacherMessage,
          req.body.language,
          req.body.addressedStudents,
          Boolean(req.body.uncertainTranscript)
        )
      );
    } catch (err) {
      handleGeminiError(err, res, MODEL_TEXT);
    }
  });

  // ---------------------------------------------------------------------------
  // 1C. DISTINCT STUDENT TEXT-TO-SPEECH (Unary WAV + Streaming PCM)
  // ---------------------------------------------------------------------------
  app.post('/api/classroom/speak', async (req: Request, res: Response) => {
    if (!STUDENT_TTS_ENABLED && !LIVE_VOICE_ENABLED) {
      return res.status(503).json({
        error: 'Student audio playback is disabled.',
        code: 'VOICE_DISABLED',
      });
    }
    if (!ensureApiKey(res)) return;
    try {
      const { studentId, text } = req.body;
      const cleanText = stripStudentIntro(text);
      if (!cleanText) return res.status(400).json({ error: 'Text is required for speech synthesis.' });

      const idKey = String(studentId || 'zahid').toLowerCase();
      const profile = STUDENT_VOICE_MAP[idKey] || STUDENT_VOICE_MAP.zahid;

      const interaction = await withTimeout(
        audioAi.interactions.create({
          model: MODEL_TTS,
          input: [
            {
              type: 'text',
              text: cleanText,
              annotations: [
                {
                  type: 'speech_metadata',
                  style: profile.styleEn,
                },
              ],
            },
          ],
          response_format: { type: 'audio' },
          generation_config: {
            speech_config: [{ language: 'en-US', voice: profile.voice }],
          },
          store: false,
        }),
        11000,
        'Voice synthesis'
      );

      const audio = interaction.output_audio;
      if (!audio?.data) return res.status(502).json({ error: 'No audio returned from Gemini TTS.' });

      res.json({
        audioBase64: audio.data,
        mimeType: audio.mime_type || 'audio/wav',
        voice: profile.voice,
        studentId: idKey,
      });
    } catch (err) {
      handleGeminiError(err, res, MODEL_TTS);
    }
  });

  app.post('/api/classroom/speak-stream', async (req: Request, res: Response) => {
    if (!STUDENT_TTS_ENABLED && !LIVE_VOICE_ENABLED) {
      return res.status(503).json({
        error: 'Student audio streaming is disabled.',
        code: 'VOICE_DISABLED',
      });
    }
    if (!ensureApiKey(res)) return;
    let aborted = false;
    res.on('close', () => {
      if (!res.writableEnded) aborted = true;
    });
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (event: string, data: any) => {
      if (aborted || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const { studentId, text } = req.body;
      const cleanText = stripStudentIntro(text);
      if (!cleanText) {
        sendEvent('error', { message: 'Text required.' });
        return res.end();
      }
      const idKey = String(studentId || 'zahid').toLowerCase();
      const profile = STUDENT_VOICE_MAP[idKey] || STUDENT_VOICE_MAP.zahid;

      if (Date.now() < ttsCooldownUntil) {
        sendEvent('fallback', { studentId: idKey, voice: profile.voice, reason: 'rate_limit' });
        return res.end();
      }

      const audioStream = await withTimeout(
        audioAi.interactions.create({
          model: MODEL_TTS,
          input: [
            {
              type: 'text',
              text: cleanText,
              annotations: [{ type: 'speech_metadata', style: profile.styleEn }],
            },
          ],
          response_format: { type: 'audio', mime_type: 'audio/l16', sample_rate: 24000 },
          generation_config: {
            speech_config: [{ language: 'en-US', voice: profile.voice }],
          },
          stream: true,
          store: false,
        }),
        3500,
        'Voice stream'
      );

      for await (const evt of audioStream as any) {
        if (aborted || res.writableEnded) break;
        if (evt.event_type === 'step.delta' && evt.delta?.type === 'audio' && evt.delta?.data) {
          sendEvent('audio', { data: evt.delta.data });
        }
      }
      sendEvent('done', { studentId: idKey, voice: profile.voice });
      if (!res.writableEnded) res.end();
    } catch (err: any) {
      const limited = isRateLimitErr(err);
      ttsCooldownUntil = Date.now() + (limited ? 120_000 : 180_000);
      sendEvent('fallback', { reason: limited ? 'rate_limit' : 'timeout' });
      if (!res.writableEnded) res.end();
    }
  });

  // ---------------------------------------------------------------------------
  // 1D. SERVER-SIDE ENGLISH SPEECH TRANSCRIPTION (Primary non-Live Audio Engine)
  // Used automatically when Cloud Speech V2 (speech.googleapis.com) is disabled.
  // ---------------------------------------------------------------------------
  const ALLOWED_AUDIO_MIMES = new Set([
    'audio/wav',
    'audio/webm',
    'audio/ogg',
    'audio/mp4',
    'audio/mpeg',
  ]);
  const SILENCE_MARKER_RE =
    /^(?:\[?\s*(?:silence|silent|inaudible|noise|no speech|background noise|music|unintelligible|blank_audio)\s*\]?|[.\s,!?-]*)$/i;

  const sttUtteranceCache = new Map<string, { ts: number; payload: any }>();

  function isSilentWavAudio(audioBase64: string, mimeType: string): boolean {
    if (mimeType !== 'audio/wav') return false;
    try {
      const buf = Buffer.from(audioBase64.trim(), 'base64');
      if (buf.length < 48 || buf.toString('ascii', 0, 4) !== 'RIFF') return false;
      let offset = 44;
      // Scan for 'data' chunk if non-standard header size
      for (let i = 12; i + 8 < Math.min(buf.length, 256); ) {
        const tag = buf.toString('ascii', i, i + 4);
        const sz = buf.readUInt32LE(i + 4);
        if (tag === 'data') {
          offset = i + 8;
          break;
        }
        i += 8 + sz;
      }
      const sampleCount = Math.floor((buf.length - offset) / 2);
      if (sampleCount < 400) return true;
      let sumSq = 0;
      let peak = 0;
      for (let i = 0; i < sampleCount; i++) {
        const s = Math.abs(buf.readInt16LE(offset + i * 2));
        if (s > peak) peak = s;
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / sampleCount);
      return peak < 150 && rms < 35;
    } catch {
      return false;
    }
  }

  app.post('/api/stt/transcribe', async (req: Request, res: Response) => {
    if (!ensureApiKey(res)) return;
    try {
      const {
        audioBase64,
        mimeType = 'audio/wav',
        topic = '',
        studentNames = [],
        codeHints = [],
        utteranceId = '',
      } = req.body || {};

      const safeUtteranceId =
        typeof utteranceId === 'string' && utteranceId.trim()
          ? utteranceId.trim().slice(0, 64)
          : '';

      if (safeUtteranceId) {
        const cached = sttUtteranceCache.get(safeUtteranceId);
        if (cached && Date.now() - cached.ts < 60_000) {
          return res.json({ ...cached.payload, deduplicated: true });
        }
      }

      if (typeof audioBase64 !== 'string' || audioBase64.trim().length < 64) {
        return res.status(400).json({ error: 'Valid audioBase64 payload is required.' });
      }
      if (audioBase64.length > 8_000_000) {
        return res.status(413).json({ error: 'Audio clip exceeds maximum allowed size.' });
      }
      const cleanMime = String(mimeType).split(';')[0].trim().toLowerCase();
      if (!ALLOWED_AUDIO_MIMES.has(cleanMime)) {
        return res.status(400).json({ error: 'Unsupported audio MIME type.' });
      }

      if (isSilentWavAudio(audioBase64, cleanMime)) {
        const silentPayload = {
          text: '',
          utteranceId: safeUtteranceId || undefined,
          engine: 'gemini-transcribe',
          model: MODEL_TRANSCRIBE,
          latencyMs: 1,
          uncertain: false,
          deduplicated: false,
          silenceGated: true,
        };
        if (safeUtteranceId) {
          sttUtteranceCache.set(safeUtteranceId, { ts: Date.now(), payload: silentPayload });
        }
        return res.json(silentPayload);
      }

      const safeTopic = String(topic || '').trim().slice(0, 80);
      const safeNames = Array.isArray(studentNames)
        ? studentNames.map((n: any) => String(n).trim().slice(0, 24)).filter(Boolean).slice(0, 5)
        : ['Zahid', 'Sara', 'Ahmed'];
      const safeCodeHints = Array.isArray(codeHints)
        ? codeHints
            .map((h: any) => String(h || '').trim().slice(0, 32))
            .filter((h: string) => /^[a-zA-Z0-9_-]{2,32}$/.test(h))
            .slice(0, 20)
        : [];
      const hintTerms = [
        ...new Set([...STT_PHRASE_HINTS.map((h) => h.value), ...safeNames, ...safeCodeHints]),
      ].join(', ');

      const prompt = `Transcribe the teacher's spoken Pakistani-accented English classroom audio verbatim into ENGLISH text ONLY.
Context topic: ${safeTopic || 'Computer Science'}.
Speech adaptation hints (apply ONLY if clearly spoken in the audio — NEVER invent or force them): ${hintTerms}.
CRITICAL RULES:
1. ENGLISH OUTPUT ONLY: Transcribe strictly using English words and standard Latin characters/punctuation. Never output Urdu/Arabic/Devanagari script or untranslated filler.
2. Preserve the teacher's exact words, numbers, operators, and intended meaning verbatim. Pay close attention to classroom names (Zahid, Sara, Ahmed) and programming terms (if, elif, else, Boolean expressions, conditional statements, for loop, while loop, real-world example).
3. NEVER fix, improve, or alter conceptual mistakes (e.g., if they say "range 1 to 5 includes 5" or "single equals checks equality", transcribe those exact words).
4. Do NOT guess or invent words during silence, breathing, clicks, or ambient noise. NEVER output the context topic or hint words unless clearly spoken in the audio. If there is no clear speech, return an empty string "".
5. Return ONLY the plain spoken transcript text with standard English punctuation and no commentary.`;

      const transcribeState = getEffectiveModelState(MODEL_TRANSCRIBE);
      const candidateModels =
        transcribeState.state === 'available'
          ? [MODEL_TRANSCRIBE, MODEL_TEXT]
          : [MODEL_TEXT];

      const tStart = Date.now();
      let lastErr: any = null;

      for (const model of candidateModels) {
        const timeoutMs = model === MODEL_TRANSCRIBE ? 3200 : 6500;
        try {
          const interaction = await callWithQuotaBackoff(
            model,
            () =>
              withTimeout(
                audioAi.interactions.create({
                  model,
                  input: [
                    { type: 'audio', mime_type: cleanMime, data: audioBase64.trim() },
                    { type: 'text', text: prompt },
                  ],
                  store: false,
                  ...(model === MODEL_TEXT
                    ? { generation_config: { thinking_level: 'minimal' } }
                    : {}),
                }),
                timeoutMs,
                `Audio transcription (${model})`
              ),
            0
          );
          const rawOut = String(interaction.output_text || '')
            .replace(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0900-\u097F]+/g, ' ')
            .trim();
          const cleaned = SILENCE_MARKER_RE.test(rawOut) ? '' : rawOut.replace(/\s+/g, ' ').trim();
          const responsePayload = {
            text: cleaned,
            utteranceId: safeUtteranceId || undefined,
            engine: 'gemini-transcribe',
            model,
            fallbackModelUsed: model !== MODEL_TRANSCRIBE,
            latencyMs: Date.now() - tStart,
            uncertain: false,
            deduplicated: false,
          };

          if (safeUtteranceId) {
            if (sttUtteranceCache.size > 200) {
              const firstKey = sttUtteranceCache.keys().next().value;
              if (firstKey) sttUtteranceCache.delete(firstKey);
            }
            sttUtteranceCache.set(safeUtteranceId, {
              ts: Date.now(),
              payload: responsePayload,
            });
          }

          return res.json(responsePayload);
        } catch (modelErr: any) {
          lastErr = modelErr;
          if (model === MODEL_TRANSCRIBE) {
            // Put stalled/429 gemini-3.5-transcribe into cooldown so subsequent utterances stay ~1s fast
            if (getEffectiveModelState(MODEL_TRANSCRIBE).state === 'available') {
              modelHealth[MODEL_TRANSCRIBE] = {
                state: 'rate_limited',
                reason: String(modelErr?.message || 'Timeout / rate limit on gemini-3.5-transcribe'),
                cooldownUntil: Date.now() + 300_000,
                lastErrorAt: Date.now(),
              };
            }
          }
        }
      }

      return handleGeminiError(lastErr || new Error('Transcription failed'), res, MODEL_TRANSCRIBE);
    } catch (err) {
      return handleGeminiError(err, res, MODEL_TRANSCRIBE);
    }
  });

  // ---------------------------------------------------------------------------
  // 2. MULTIMODAL WORKSPACE SNAPSHOT CHECK (Whiteboard / Code / Slides)
  // ---------------------------------------------------------------------------
  app.post('/api/classroom/analyze-artifact', async (req: Request, res: Response) => {
    if (!ensureApiKey(res)) return;
    try {
      const { topic, artifactType, codeSnapshot, codeOutput, imageBase64, slideText } = req.body;
      const input: any[] = [];
      if (imageBase64 && typeof imageBase64 === 'string' && imageBase64.startsWith('data:image/')) {
        const match = imageBase64.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
        if (match) {
          input.push({ type: 'image', mime_type: match[1], data: match[2] });
        }
      }
      input.push({
        type: 'text',
        text: `Topic: ${topic}. Artifact type: ${artifactType}. Language: English.
${codeSnapshot ? `Code:\n${codeSnapshot.slice(0, 3000)}\nOutput:\n${(codeOutput || '').slice(0, 1000)}` : ''}
${slideText ? `Slide Content:\n${slideText.slice(0, 2000)}` : ''}
Briefly describe what the teacher is presenting so a curious student can reference it, and give 1 short constructive pedagogical tip.`,
      });

      const interaction = await callWithQuotaBackoff(MODEL_TEXT, () =>
        ai.interactions.create({
          model: MODEL_TEXT,
          system_instruction: 'You are an expert educational coach inspecting a teacher artifact. Return crisp, practical JSON.',
          input,
          store: false,
          response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              suggestedStudentQuestion: { type: 'string' },
              coachingTip: { type: 'string' },
            },
            required: ['summary', 'suggestedStudentQuestion', 'coachingTip'],
          },
          },
        })
      );

      res.json(safeParseJson(interaction.output_text, { summary: '', suggestedStudentQuestion: '', coachingTip: '' }));
    } catch (err) {
      handleGeminiError(err, res, MODEL_TEXT);
    }
  });

  // ---------------------------------------------------------------------------
  // 3. INTELLIGENT TEACHING EVALUATION REPORT (Evidence-Based Rubric)
  // ---------------------------------------------------------------------------
  app.post('/api/evaluation/generate', async (req: Request, res: Response) => {
    if (!ensureApiKey(res)) return;
    try {
      const {
        topic,
        subject,
        difficulty,
        language,
        durationSeconds,
        transcript,
        studentStates,
        codeSnapshot,
        codeOutput,
        cameraCheck,
        contextConsent,
      } = req.body;

      const rawTranscript = Array.isArray(transcript) ? transcript : [];
      const seenKeys = new Map<string, number>();
      const dedupedTranscript: any[] = [];
      for (const entry of rawTranscript) {
        const dedupKey = entry?.utteranceId
          ? `utt:${String(entry.utteranceId)}`
          : entry?.id
          ? `id:${String(entry.id)}`
          : '';
        if (dedupKey && seenKeys.has(dedupKey)) {
          dedupedTranscript[seenKeys.get(dedupKey)!] = entry;
          continue;
        }
        if (dedupKey) seenKeys.set(dedupKey, dedupedTranscript.length);
        dedupedTranscript.push(entry);
      }

      const teacherTurns = dedupedTranscript.filter(
        (m: any) => m.speakerRole === 'teacher'
      );

      if (teacherTurns.length === 0) {
        return res.json({
          insufficientEvidence: true,
          insufficientReason:
            'No teacher explanations were recorded in this session transcript, so an evidence-based evaluation cannot be computed.',
          overallScore: null,
          rubric: {
            communication: { score: null, weight: 25, rationale: 'Insufficient evidence.' },
            conceptAccuracy: { score: null, weight: 35, rationale: 'Insufficient evidence.' },
            explanationClarity: { score: null, weight: 20, rationale: 'Insufficient evidence.' },
            engagement: { score: null, weight: 20, rationale: 'Insufficient evidence.' },
          },
          mistakesAndCorrections: [],
          transcriptEvidence: [],
          keyTimestamps: [],
          strengths: [],
          weaknesses: [],
          studentUnderstanding: studentStates || [],
          recommendations: ['Speak or type at least a few explanations and respond to student questions before ending the session.'],
          nextSessionGoals: ['Explain the core definition in your own words', 'Include one concrete example', 'Check for student understanding'],
          cameraObservation: cameraCheck || null,
          qualifiesForRubric: false,
        });
      }

      const fullTranscript = dedupedTranscript
        .map((m: any) => `[${m.timestampLabel || '00:00'}] ${m.speakerName} (${m.speakerRole}): ${m.text}`)
        .join('\n');

      const systemInstruction = `You are a rigorous, evidence-based teaching evaluator for TeachRelay.
Evaluate the HUMAN TEACHER's performance strictly using the ACTUAL transcript provided below. Never fabricate quotes, timestamps, or mistakes.

Scoring Rubric (weighted out of 100):
- Communication skills: 25% (tone, structure, responsiveness, active listening)
- Concept accuracy: 35% (technical correctness, precision of definitions/code, handling misconceptions)
- Explanation clarity: 20% (scaffolding, analogies, concrete examples, step-by-step flow)
- Student interaction and engagement: 20% (answering hand raises, calling on students by name, checking comprehension)

CRITICAL INTEGRITY RULES:
1. If the transcript has fewer than 2 meaningful teacher turns OR very little subject content (< 25 words from teacher), set insufficientEvidence: true, keep scores conservative and honest, and explain why more evidence is needed.
2. Every quote in transcriptEvidence MUST appear verbatim (or closely excerpted) from the provided transcript with its real [MM:SS] timestamp.
3. Only list conceptual mistakes in mistakesAndCorrections if the teacher ACTUALLY stated an inaccuracy or missed correcting an explicit student error. If none occurred, return an empty array [].
4. Compute overallScore = Math.round(communication*0.25 + conceptAccuracy*0.35 + explanationClarity*0.20 + engagement*0.20).
5. Optional cameraCheck only reports observable framing/lighting/visibility. NEVER infer personality, confidence, intelligence, or emotional state from camera appearance.
6. Set qualifiesForRubric = (!insufficientEvidence && overallScore >= 70 && conceptAccuracy >= 75 && teacherTurns.length >= 2).
7. Write all feedback in clear, encouraging, specific English.`;

      const promptText = `Session Metadata:
- Subject: ${subject}
- Topic: ${topic}
- Difficulty: ${difficulty}
- Duration: ${Math.floor((durationSeconds || 0) / 60)}m ${(durationSeconds || 0) % 60}s
- Teacher turns count: ${teacherTurns.length}

Final AI Student States:
${(studentStates || []).map((s: any) => `- ${s.name}: ${s.understanding}/100 (${s.reaction})`).join('\n')}

${contextConsent && codeSnapshot ? `Live Code Presented:\n${codeSnapshot.slice(0, 2000)}\nCode Output:\n${(codeOutput || '').slice(0, 800)}` : ''}

${cameraCheck ? `Observable Camera Framing Check (non-inferential): ${JSON.stringify(cameraCheck)}` : 'Camera check: Not enabled'}

ACTUAL SESSION TRANSCRIPT:
${fullTranscript}

Generate the complete evidence-based JSON evaluation report.`;

      const interaction = await callWithQuotaBackoff(MODEL_TEXT, () =>
        ai.interactions.create({
          model: MODEL_TEXT,
          system_instruction: systemInstruction,
          input: promptText,
          store: false,
          response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              insufficientEvidence: { type: 'boolean' },
              insufficientReason: { type: 'string' },
              overallScore: { type: 'integer' },
              rubric: {
                type: 'object',
                properties: {
                  communication: {
                    type: 'object',
                    properties: { score: { type: 'integer' }, weight: { type: 'integer' }, rationale: { type: 'string' } },
                    required: ['score', 'weight', 'rationale'],
                  },
                  conceptAccuracy: {
                    type: 'object',
                    properties: { score: { type: 'integer' }, weight: { type: 'integer' }, rationale: { type: 'string' } },
                    required: ['score', 'weight', 'rationale'],
                  },
                  explanationClarity: {
                    type: 'object',
                    properties: { score: { type: 'integer' }, weight: { type: 'integer' }, rationale: { type: 'string' } },
                    required: ['score', 'weight', 'rationale'],
                  },
                  engagement: {
                    type: 'object',
                    properties: { score: { type: 'integer' }, weight: { type: 'integer' }, rationale: { type: 'string' } },
                    required: ['score', 'weight', 'rationale'],
                  },
                },
                required: ['communication', 'conceptAccuracy', 'explanationClarity', 'engagement'],
              },
              mistakesAndCorrections: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    timestamp: { type: 'string' },
                    mistake: { type: 'string' },
                    correction: { type: 'string' },
                  },
                  required: ['timestamp', 'mistake', 'correction'],
                },
              },
              transcriptEvidence: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    timestamp: { type: 'string' },
                    speaker: { type: 'string' },
                    quote: { type: 'string' },
                    impact: { type: 'string' },
                  },
                  required: ['timestamp', 'speaker', 'quote', 'impact'],
                },
              },
              keyTimestamps: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    time: { type: 'string' },
                    event: { type: 'string' },
                  },
                  required: ['time', 'event'],
                },
              },
              strengths: { type: 'array', items: { type: 'string' } },
              weaknesses: { type: 'array', items: { type: 'string' } },
              studentUnderstanding: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    level: { type: 'integer' },
                    takeaway: { type: 'string' },
                  },
                  required: ['name', 'level', 'takeaway'],
                },
              },
              recommendations: { type: 'array', items: { type: 'string' } },
              nextSessionGoals: { type: 'array', items: { type: 'string' } },
              cameraSummary: { type: 'string' },
              qualifiesForRubric: { type: 'boolean' },
            },
            required: [
              'insufficientEvidence',
              'overallScore',
              'rubric',
              'mistakesAndCorrections',
              'transcriptEvidence',
              'keyTimestamps',
              'strengths',
              'weaknesses',
              'studentUnderstanding',
              'recommendations',
              'nextSessionGoals',
              'qualifiesForRubric',
            ],
          },
          },
        })
      );

      const report = safeParseJson<any>(interaction.output_text, null);
      if (!report) {
        return res.status(502).json({ error: 'Could not parse evaluation report from Gemini.' });
      }

      // Server-side enforce weighted score & qualification math
      const comm = Math.max(0, Math.min(100, Number(report.rubric.communication.score) || 0));
      const acc = Math.max(0, Math.min(100, Number(report.rubric.conceptAccuracy.score) || 0));
      const clar = Math.max(0, Math.min(100, Number(report.rubric.explanationClarity.score) || 0));
      const eng = Math.max(0, Math.min(100, Number(report.rubric.engagement.score) || 0));
      report.rubric.communication = { ...report.rubric.communication, score: comm, weight: 25 };
      report.rubric.conceptAccuracy = { ...report.rubric.conceptAccuracy, score: acc, weight: 35 };
      report.rubric.explanationClarity = { ...report.rubric.explanationClarity, score: clar, weight: 20 };
      report.rubric.engagement = { ...report.rubric.engagement, score: eng, weight: 20 };
      report.overallScore = Math.round(comm * 0.25 + acc * 0.35 + clar * 0.2 + eng * 0.2);
      report.qualifiesForRubric = !report.insufficientEvidence && report.overallScore >= 70 && acc >= 75;
      report.cameraObservation = cameraCheck || null;

      res.json(report);
    } catch (err) {
      handleGeminiError(err, res, MODEL_TEXT);
    }
  });

  // ---------------------------------------------------------------------------
  // 4. OPTIONAL OBSERVABLE CAMERA FRAMING CHECK (No Personality/Emotion Inference)
  // ---------------------------------------------------------------------------
  app.post('/api/evaluation/camera-framing', async (req: Request, res: Response) => {
    if (!ensureApiKey(res)) return;
    try {
      const { frameBase64 } = req.body;
      if (!frameBase64 || !frameBase64.startsWith('data:image/')) {
        return res.status(400).json({ error: 'Valid image frame required.' });
      }
      const match = frameBase64.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
      if (!match) return res.status(400).json({ error: 'Unsupported image format.' });

      const interaction = await callWithQuotaBackoff(MODEL_TEXT, () =>
        ai.interactions.create({
          model: MODEL_TEXT,
          system_instruction:
            'Inspect ONLY objective, observable video framing and lighting conditions for teaching presentation (framing center, lighting visibility, head-room, background clutter). STRICTLY DO NOT infer personality, confidence, intelligence, trustworthiness, or emotional state.',
          input: [
            { type: 'image', mime_type: match[1], data: match[2] },
            { type: 'text', text: 'Provide concise observable framing feedback.' },
          ],
          store: false,
          response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              framing: { type: 'string' },
              lighting: { type: 'string' },
              visibility: { type: 'string' },
              suggestions: { type: 'array', items: { type: 'string' } },
            },
            required: ['framing', 'lighting', 'visibility', 'suggestions'],
          },
          },
        })
      );

      res.json(safeParseJson(interaction.output_text, null));
    } catch (err) {
      handleGeminiError(err, res, MODEL_TEXT);
    }
  });

  // ---------------------------------------------------------------------------
  // 5. PEER TEACHER QUALIFICATION — Final 3-Question Assessment
  // ---------------------------------------------------------------------------
  app.post('/api/assessment/generate', async (req: Request, res: Response) => {
    if (!ensureApiKey(res)) return;
    try {
      const { topic, subject, difficulty } = req.body;
      const interaction = await callWithQuotaBackoff(MODEL_TEXT, () =>
        ai.interactions.create({
          model: MODEL_TEXT,
          system_instruction:
            'You are a peer teacher certification examiner. Create exactly 3 rigorous conceptual multiple-choice questions that test whether a student can accurately teach and catch common misconceptions about the topic.',
          input: `Create 3 final peer-teacher qualification questions for Subject: "${subject || 'Computer Science'}", Topic: "${topic}", Difficulty: "${difficulty || 'Intermediate'}".`,
          store: false,
          response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              questions: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    question: { type: 'string' },
                    options: { type: 'array', items: { type: 'string' } },
                    correctIndex: { type: 'integer' },
                    explanation: { type: 'string' },
                  },
                  required: ['id', 'question', 'options', 'correctIndex', 'explanation'],
                },
              },
            },
            required: ['questions'],
          },
          },
        })
      );

      const data = safeParseJson<any>(interaction.output_text, { questions: [] });
      if (!Array.isArray(data.questions) || data.questions.length === 0) {
        return res.status(502).json({ error: 'Failed to generate assessment questions.' });
      }
      data.questions = data.questions.slice(0, 3);
      res.json(data);
    } catch (err) {
      handleGeminiError(err, res, MODEL_TEXT);
    }
  });

  // ---------------------------------------------------------------------------
  // 6. REAL PEER CLASSROOM — Shared Authoritative Coordinator + AI Instructor
  // ---------------------------------------------------------------------------
  const peerCoordinator = new PeerRoomCoordinator();
  const localRoomSockets = new Map<string, Map<string, WebSocket>>();
  const localSseClients = new Map<string, Set<Response>>();
  const socketMeta = new WeakMap<
    WebSocket,
    { roomCode: string | null; clientId: string | null; missedPongs: number; lastTouchAt: number }
  >();

  function sendToLocalRoom(roomCode: string, payload: any, excludeWs?: WebSocket) {
    const code = normalizeRoomCode(roomCode);
    const raw = JSON.stringify(payload);
    const sockMap = localRoomSockets.get(code);
    if (sockMap) {
      if (payload.targetId) {
        const targetSock = sockMap.get(String(payload.targetId));
        if (targetSock && targetSock !== excludeWs && targetSock.readyState === WebSocket.OPEN) {
          try {
            targetSock.send(raw);
          } catch {}
        }
      } else {
        for (const sock of sockMap.values()) {
          if (sock !== excludeWs && sock.readyState === WebSocket.OPEN) {
            try {
              sock.send(raw);
            } catch {}
          }
        }
      }
    }
    const sseSet = localSseClients.get(code);
    if (sseSet && sseSet.size > 0 && !payload.targetId) {
      const sseFrame = `event: peer\ndata: ${raw}\n\n`;
      for (const res of sseSet) {
        if (!res.writableEnded) {
          try {
            res.write(sseFrame);
          } catch {}
        }
      }
    }
  }

  peerCoordinator.on('remote-event', (evt: CrossInstanceRoomEvent) => {
    sendToLocalRoom(evt.roomCode, evt.payload);
  });

  // Periodic WS heartbeat (15s) to keep Cloud Run / Nginx connections alive and prune dead clients
  const peerHeartbeatInterval = setInterval(() => {
    for (const [roomCode, sockMap] of localRoomSockets.entries()) {
      for (const [cid, sock] of Array.from(sockMap.entries())) {
        const meta = socketMeta.get(sock);
        if (!meta) continue;
        if (meta.missedPongs >= 2 || sock.readyState !== WebSocket.OPEN) {
          sockMap.delete(cid);
          try {
            sock.terminate();
          } catch {}
          void handlePeerDisconnect(roomCode, cid, sock, 'timeout');
          continue;
        }
        meta.missedPongs += 1;
        try {
          sock.ping();
          sock.send(JSON.stringify({ type: 'heartbeat', serverTime: Date.now() }));
        } catch {}
      }
    }
  }, 15_000);

  async function handlePeerDisconnect(
    roomCode: string,
    cid: string,
    expectedWs: WebSocket | null,
    reason: 'left' | 'disconnected' | 'timeout'
  ) {
    const sockMap = localRoomSockets.get(roomCode);
    const currentWs = sockMap?.get(cid);
    if (expectedWs && currentWs && currentWs !== expectedWs) {
      // Participant already reconnected on a newer socket; ignore stale socket close!
      return;
    }
    if (sockMap) {
      sockMap.delete(cid);
      if (sockMap.size === 0) localRoomSockets.delete(roomCode);
    }

    const mutation = await peerCoordinator.withRoomMutation(roomCode, { createIfMissing: false }, (room) => {
      const idx = room.participants.findIndex((p) => p.clientId === cid);
      if (idx === -1) return null;
      const [leaving] = room.participants.splice(idx, 1);
      room.presenterQueue = room.presenterQueue.filter((id) => id !== cid);
      if (room.currentPresenterId === cid) {
        const nextTeacher = room.participants.find((p) => p.role === 'teacher');
        room.currentPresenterId = (nextTeacher || room.participants[0])?.clientId || null;
      }
      const sysMsg: PeerChatMessage = {
        id: `sys_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        senderId: 'system',
        senderName: 'Classroom',
        senderRole: 'system',
        text:
          reason === 'timeout'
            ? `${leaving.name} timed out and left the classroom.`
            : `${leaving.name} left the classroom.`,
        timestamp: Date.now(),
        timeLabel: formatTimeLabel(),
      };
      room.messages.push(sysMsg);
      const snapshot = toPublicRoomSnapshot(room);
      return {
        result: leaving,
        broadcastPayload: {
          type: 'room:state',
          state: snapshot,
          event: { kind: 'user:left', clientId: cid, name: leaving.name, role: leaving.role },
        },
      };
    });

    if (mutation?.event) {
      sendToLocalRoom(mutation.room.code, mutation.event.payload);
    }
  }

  async function applyPeerRoomAction(
    roomCode: string,
    cid: string,
    msg: any,
    originWs?: WebSocket
  ): Promise<{ ok: boolean; error?: string; snapshot?: any; ackPayload?: any }> {
    const code = normalizeRoomCode(roomCode);
    const nowLabel = formatTimeLabel();

    if (msg.type === 'rtc:signal' && msg.targetId) {
      const snapshot = await peerCoordinator.getRoomSnapshot(code);
      const sender = snapshot?.participants.find((p) => p.clientId === cid);
      const payload = {
        type: 'rtc:signal',
        targetId: String(msg.targetId),
        fromId: sender?.clientId || cid,
        fromName: sender?.name || 'Participant',
        signal: msg.signal,
      };
      const targetSock = localRoomSockets.get(code)?.get(String(msg.targetId));
      if (targetSock && targetSock.readyState === WebSocket.OPEN) {
        targetSock.send(JSON.stringify(payload));
      } else {
        await peerCoordinator.publishDirectEvent(code, payload);
      }
      return { ok: true, snapshot };
    }

    if (msg.type === 'rtc:media-state') {
      const payload = {
        type: 'rtc:media-state',
        clientId: cid,
        state: msg.state,
      };
      sendToLocalRoom(code, payload, originWs);
      await peerCoordinator.publishDirectEvent(code, payload);
      return { ok: true };
    }

    const mutation = await peerCoordinator.withRoomMutation(code, { createIfMissing: false }, (room) => {
      const participant = room.participants.find((p) => p.clientId === cid);
      if (!participant) return null;
      participant.lastSeenAt = Date.now();

      if (msg.type === 'chat') {
        const text = String(msg.text || '').trim().slice(0, 1200);
        if (!text) return null;
        const chatId = String(msg.id || `m_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`);
        if (room.messages.some((m) => m.id === chatId)) {
          return { result: null, emitSnapshot: false, broadcastPayload: null };
        }
        const chatMsg: PeerChatMessage = {
          id: chatId,
          senderId: participant.clientId,
          senderName: participant.name,
          senderRole: participant.role,
          text,
          timestamp: Date.now(),
          timeLabel: nowLabel,
        };
        room.messages.push(chatMsg);
        return {
          result: chatMsg,
          broadcastPayload: { type: 'chat:new', message: chatMsg, revision: room.revision + 1 },
        };
      }

      if (msg.type === 'ai_instructor_message') {
        const text = String(msg.text || '').trim().slice(0, 3500);
        if (!text) return null;
        const aiId = String(msg.id || `ai_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`);
        if (room.messages.some((m) => m.id === aiId)) {
          return { result: null, emitSnapshot: false, broadcastPayload: null };
        }
        const aiMsg: PeerChatMessage = {
          id: aiId,
          senderId: 'ai-instructor',
          senderName: 'Gemini AI Instructor',
          senderRole: 'ai-instructor',
          text,
          timestamp: Date.now(),
          timeLabel: nowLabel,
        };
        room.messages.push(aiMsg);
        return {
          result: aiMsg,
          broadcastPayload: { type: 'chat:new', message: aiMsg, revision: room.revision + 1 },
        };
      }

      if (msg.type === 'hand:toggle') {
        participant.handRaised = !participant.handRaised;
        if (participant.handRaised && !room.presenterQueue.includes(participant.clientId)) {
          room.presenterQueue.push(participant.clientId);
        } else if (!participant.handRaised) {
          room.presenterQueue = room.presenterQueue.filter((id) => id !== participant.clientId);
        }
        const snapshot = toPublicRoomSnapshot(room);
        return {
          result: participant.handRaised,
          broadcastPayload: {
            type: 'room:state',
            state: snapshot,
            event: { kind: 'hand:changed', clientId: participant.clientId, handRaised: participant.handRaised },
          },
        };
      }

      if (msg.type === 'presenter:set') {
        const targetId = String(msg.presenterId || '');
        const target = room.participants.find((p) => p.clientId === targetId);
        if (!target) return null;
        const hasTeacher = room.participants.some((p) => p.role === 'teacher');
        if (hasTeacher && participant.role !== 'teacher' && room.currentPresenterId !== participant.clientId) {
          return null;
        }
        room.currentPresenterId = targetId;
        room.presenterQueue = room.presenterQueue.filter((id) => id !== targetId);
        target.handRaised = false;
        room.messages.push({
          id: `sys_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          senderId: 'system',
          senderName: 'Classroom',
          senderRole: 'system',
          text: `${target.name} is now presenting.`,
          timestamp: Date.now(),
          timeLabel: nowLabel,
        });
        const snapshot = toPublicRoomSnapshot(room);
        return {
          result: targetId,
          broadcastPayload: {
            type: 'room:state',
            state: snapshot,
            event: { kind: 'presenter:changed', presenterId: targetId, presenterName: target.name },
          },
        };
      }

      if (msg.type === 'room:config') {
        if (msg.topic) room.topic = String(msg.topic).slice(0, 80);
        if (msg.durationMinutes) {
          const mins = Math.max(5, Math.min(60, Number(msg.durationMinutes) || 15));
          room.durationMinutes = mins;
          if (!room.timerRunning) room.remainingSeconds = mins * 60;
        }
        if (!Array.isArray(room.slides) || room.slides.length === 0) {
          room.slides = [{ title: room.slideTitle, content: room.slideContent }];
        }
        if (msg.addSlide) {
          const nextNum = room.slides.length + 1;
          room.slides.push({
            title: `${room.topic} — Slide ${nextNum}`,
            content: '',
          });
          room.slideIndex = room.slides.length - 1;
        } else if (typeof msg.slideIndex === 'number' && Number.isFinite(msg.slideIndex)) {
          room.slideIndex = Math.max(0, Math.min(room.slides.length - 1, Math.floor(msg.slideIndex)));
        }
        const activeSlide = room.slides[room.slideIndex] || room.slides[0];
        if (typeof msg.slideTitle === 'string') {
          activeSlide.title = msg.slideTitle.slice(0, 120);
        }
        if (typeof msg.slideContent === 'string') {
          activeSlide.content = msg.slideContent.slice(0, 4000);
        }
        room.slideTitle = activeSlide.title;
        room.slideContent = activeSlide.content;
        const snapshot = toPublicRoomSnapshot(room);
        return {
          result: true,
          broadcastPayload: {
            type: 'room:state',
            state: snapshot,
            editedByClientId: participant.clientId,
            clientSeq: msg.clientSeq,
          },
        };
      }

      if (msg.type === 'timer:control') {
        if (msg.action === 'start') {
          room.timerRunning = true;
          room.timerEndsAt = Date.now() + room.remainingSeconds * 1000;
        } else if (msg.action === 'pause') {
          if (room.timerRunning && room.timerEndsAt) {
            room.remainingSeconds = Math.max(0, Math.round((room.timerEndsAt - Date.now()) / 1000));
          }
          room.timerRunning = false;
          room.timerEndsAt = null;
        } else if (msg.action === 'reset') {
          room.timerRunning = false;
          room.timerEndsAt = null;
          room.remainingSeconds = room.durationMinutes * 60;
        }
        const snapshot = toPublicRoomSnapshot(room);
        return {
          result: true,
          broadcastPayload: { type: 'room:state', state: snapshot, event: { kind: 'timer:sync' } },
        };
      }

      if (msg.type === 'wb:stroke' && msg.op) {
        const opId = String(msg.op.id || `op_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`);
        if (room.whiteboardOps.some((o) => o.id === opId)) {
          return { result: null, emitSnapshot: false, broadcastPayload: null };
        }
        const op = { ...msg.op, id: opId, authorId: participant.clientId };
        room.whiteboardOps.push(op);
        if (room.whiteboardOps.length > 300) {
          room.whiteboardOps = room.whiteboardOps.slice(-300);
        }
        return {
          result: op,
          broadcastPayload: { type: 'wb:stroke', op, revision: room.revision + 1 },
        };
      }

      if (msg.type === 'wb:undo') {
        if (room.whiteboardOps.length === 0) {
          return { result: false, emitSnapshot: false, broadcastPayload: null };
        }
        let removeIdx = -1;
        for (let i = room.whiteboardOps.length - 1; i >= 0; i--) {
          if (room.whiteboardOps[i].authorId === participant.clientId) {
            removeIdx = i;
            break;
          }
        }
        if (removeIdx === -1 && (participant.role === 'teacher' || room.currentPresenterId === participant.clientId)) {
          removeIdx = room.whiteboardOps.length - 1;
        }
        if (removeIdx === -1) {
          removeIdx = room.whiteboardOps.length - 1;
        }
        room.whiteboardOps.splice(removeIdx, 1);
        const snapshot = toPublicRoomSnapshot(room);
        return {
          result: true,
          broadcastPayload: {
            type: 'wb:sync',
            whiteboardOps: snapshot.whiteboardOps,
            revision: snapshot.revision,
          },
        };
      }

      if (msg.type === 'wb:clear') {
        room.whiteboardOps = [];
        return {
          result: true,
          broadcastPayload: { type: 'wb:clear', revision: room.revision + 1 },
        };
      }

      return null;
    });

    if (!mutation) {
      return { ok: false, error: 'Room or participant session not active.' };
    }

    if (mutation.event) {
      // Avoid echoing strokes right back to the drawing socket; send ack instead
      if (mutation.event.payload?.type === 'wb:stroke' && originWs) {
        sendToLocalRoom(mutation.room.code, mutation.event.payload, originWs);
        if (originWs.readyState === WebSocket.OPEN) {
          originWs.send(
            JSON.stringify({
              type: 'wb:ack',
              opId: mutation.event.payload.op.id,
              revision: mutation.snapshot.revision,
            })
          );
        }
      } else {
        sendToLocalRoom(mutation.room.code, mutation.event.payload);
      }
    }

    return { ok: true, snapshot: mutation.snapshot };
  }

  app.post('/api/peer/ai-instructor', async (req: Request, res: Response) => {
    if (!ensureApiKey(res)) return;
    try {
      const {
        mode,
        topic: bodyTopic,
        roomCode: rawRoomCode,
        participants: bodyParticipants,
        chatMessages: bodyChatMessages,
        raisedHands: bodyRaisedHands,
        currentPresenter: bodyPresenter,
        broadcastToRoom: shouldBroadcast = false,
      } = req.body;

      const normalizedCode = rawRoomCode ? normalizeRoomCode(rawRoomCode) : '';
      const serverSnapshot = normalizedCode ? await peerCoordinator.getRoomSnapshot(normalizedCode) : null;

      const effectiveTopic = serverSnapshot?.topic || bodyTopic || 'Programming';
      const effectiveParticipants = serverSnapshot?.participants || bodyParticipants || [];
      const effectiveChat = serverSnapshot?.messages || bodyChatMessages || [];
      const effectiveRaised = serverSnapshot
        ? serverSnapshot.participants.filter((p) => p.handRaised).map((p) => p.name)
        : bodyRaisedHands || [];
      const effectivePresenter = serverSnapshot
        ? serverSnapshot.participants.find((p) => p.clientId === serverSnapshot.currentPresenterId)?.name
        : bodyPresenter;

      const participantList = effectiveParticipants
        .map((p: any) => `- ${p.name} (${p.role})`)
        .join('\n');
      const chatLog = effectiveChat
        .slice(-20)
        .map((m: any) => `[${m.timeLabel || ''}] ${m.senderName} (${m.senderRole}): ${m.text}`)
        .join('\n');

      const taskInstruction: Record<string, string> = {
        welcome: `Welcome the real participants warmly to room ${normalizedCode || rawRoomCode} for the topic "${effectiveTopic}". Introduce the presenter if assigned, explain how raising hands works, and propose a crisp 3-step session agenda.`,
        moderate: `Coordinate speaking turns based on raised hands (${effectiveRaised.join(', ') || 'none currently'}), summarize what was asked in chat, and offer 1 helpful hint or conceptual clarification if a misunderstanding appears.`,
        check_misconceptions: `Review the recent chat carefully for clear conceptual misunderstandings about "${effectiveTopic}". If you spot one, explain the correction gently and clearly. If none exist, affirm what is accurate and offer one deeper discussion prompt.`,
        summary: `Generate a structured lesson summary covering: (1) Key concepts discussed, (2) Questions raised & clarified, (3) Recommended follow-up exercise.`,
      };

      const interaction = await callWithQuotaBackoff(MODEL_TEXT, () =>
        ai.interactions.create({
          model: MODEL_TEXT,
          system_instruction: `You are the TeachRelay AI Instructor supervising a REAL multi-user peer classroom.
Never pretend you are a human participant—always speak transparently as the AI Instructor.
Keep responses clear, structured, neutral, and pedagogically supportive. Do not fabricate quotes or participants.`,
          input: `Room: ${normalizedCode || rawRoomCode} | Topic: ${effectiveTopic} | Current Presenter: ${effectivePresenter || 'Not assigned'}
Participants currently connected:
${participantList || '(None)'}

Recent Chat Log:
${chatLog || '(No chat messages yet)'}

Task: ${taskInstruction[mode] || taskInstruction.moderate}`,
          store: false,
        })
      );

      const messageText = interaction.output_text || 'Unable to generate AI Instructor guidance right now.';
      const messageId = `ai_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      let broadcasted = false;

      if (shouldBroadcast && normalizedCode) {
        const mutation = await peerCoordinator.withRoomMutation(
          normalizedCode,
          { createIfMissing: false },
          (room) => {
            if (room.messages.some((m) => m.id === messageId)) return null;
            const aiMsg: PeerChatMessage = {
              id: messageId,
              senderId: 'ai-instructor',
              senderName: 'Gemini AI Instructor',
              senderRole: 'ai-instructor',
              text: messageText,
              timestamp: Date.now(),
              timeLabel: formatTimeLabel(),
            };
            room.messages.push(aiMsg);
            return {
              result: aiMsg,
              broadcastPayload: { type: 'chat:new', message: aiMsg, revision: room.revision + 1 },
            };
          }
        );
        if (mutation?.event) {
          sendToLocalRoom(mutation.room.code, mutation.event.payload);
          broadcasted = true;
        }
      }

      res.json({
        message: messageText,
        messageId,
        broadcasted,
        mode,
        timestamp: Date.now(),
      });
    } catch (err) {
      handleGeminiError(err, res, MODEL_TEXT);
    }
  });

  // ---------------------------------------------------------------------------
  // HTTP SERVER + WEBSOCKETS (Real Peer Classroom + Gemini Live Voice Bridge)
  // ---------------------------------------------------------------------------
  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  // Expose active room directory from shared authoritative store
  app.get('/api/peer/rooms', async (_req, res) => {
    const list = await peerCoordinator.listActiveRooms();
    res.json({
      rooms: list,
      instanceId: peerCoordinator.instanceId,
      syncMode: peerCoordinator.getEffectiveSyncMode(),
    });
  });

  app.get('/api/peer/status', async (_req, res) => {
    const roomsList = await peerCoordinator.listActiveRooms();
    let localConnections = 0;
    for (const m of localRoomSockets.values()) localConnections += m.size;
    res.json({
      status: 'ok',
      instanceId: peerCoordinator.instanceId,
      syncMode: peerCoordinator.getEffectiveSyncMode(),
      kService: process.env.K_SERVICE || null,
      kRevision: process.env.K_REVISION || null,
      activeRoomsCount: roomsList.length,
      localConnectionsCount: localConnections,
      heartbeatIntervalMs: 15_000,
    });
  });

  // WebRTC ICE Servers endpoint (STUN + optional configurable TURN)
  app.get('/api/webrtc/ice-servers', (_req, res) => {
    const stunUrls = [
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
      'stun:stun2.l.google.com:19302',
    ];
    const iceServers: any[] = [{ urls: stunUrls }];

    const rawTurnUrls = (process.env.TURN_URLS || '').trim();
    const turnUser = (process.env.TURN_USERNAME || '').trim();
    const turnCred = (process.env.TURN_CREDENTIAL || '').trim();

    if (rawTurnUrls) {
      const urls = rawTurnUrls.split(',').map((u) => u.trim()).filter(Boolean);
      if (urls.length > 0) {
        iceServers.push({
          urls,
          username: turnUser || undefined,
          credential: turnCred || undefined,
        });
      }
    }

    res.json({
      iceServers,
      turnConfigured: Boolean(rawTurnUrls),
      stunOnly: !Boolean(rawTurnUrls),
      provider: rawTurnUrls ? 'configured-turn' : 'google-stun',
    });
  });

  // Tab-close / sendBeacon immediate leave handler
  app.post('/api/peer/leave', async (req, res) => {
    try {
      const body = typeof req.body === 'string' ? safeParseJson<any>(req.body, {}) : req.body || {};
      const roomCode = normalizeRoomCode(body.roomCode);
      const clientId = String(body.clientId || '').trim();
      const sessionToken = String(body.sessionToken || '').trim();
      if (!clientId) return res.status(400).json({ error: 'clientId required' });

      const snap = await peerCoordinator.getRoomSnapshot(roomCode);
      if (!snap) return res.json({ ok: true });

      const mutation = await peerCoordinator.withRoomMutation(roomCode, { createIfMissing: false }, (room) => {
        const p = room.participants.find((u) => u.clientId === clientId);
        if (!p) return null;
        if (sessionToken && p.sessionToken !== sessionToken) return null;
        room.participants = room.participants.filter((u) => u.clientId !== clientId);
        room.presenterQueue = room.presenterQueue.filter((id) => id !== clientId);
        if (room.currentPresenterId === clientId) {
          const nextTeacher = room.participants.find((u) => u.role === 'teacher');
          room.currentPresenterId = (nextTeacher || room.participants[0])?.clientId || null;
        }
        room.messages.push({
          id: `sys_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          senderId: 'system',
          senderName: 'Classroom',
          senderRole: 'system',
          text: `${p.name} left the classroom.`,
          timestamp: Date.now(),
          timeLabel: formatTimeLabel(),
        });
        const nextSnap = toPublicRoomSnapshot(room);
        return {
          result: true,
          broadcastPayload: {
            type: 'room:state',
            state: nextSnap,
            event: { kind: 'user:left', clientId, name: p.name, role: p.role },
          },
        };
      });

      const localSock = localRoomSockets.get(roomCode)?.get(clientId);
      if (localSock) {
        localRoomSockets.get(roomCode)?.delete(clientId);
        try {
          localSock.close(1000, 'Left room');
        } catch {}
      }
      if (mutation?.event) {
        sendToLocalRoom(roomCode, mutation.event.payload);
      }
      res.json({ ok: true });
    } catch {
      res.status(200).json({ ok: true });
    }
  });

  // SSE + HTTP POST Fallback for restrictive proxies that block WebSocket upgrades
  app.get('/api/peer/rooms/:code/stream', async (req, res) => {
    const code = normalizeRoomCode(req.params.code);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let set = localSseClients.get(code);
    if (!set) {
      set = new Set();
      localSseClients.set(code, set);
    }
    set.add(res);

    const snapshot = await peerCoordinator.getRoomSnapshot(code);
    if (snapshot) {
      res.write(`event: peer\ndata: ${JSON.stringify({ type: 'room:state', state: snapshot })}\n\n`);
    }

    const keepAlive = setInterval(() => {
      if (!res.writableEnded) res.write(': keepalive\n\n');
    }, 15_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      set?.delete(res);
      if (set && set.size === 0) localSseClients.delete(code);
    });
  });

  app.post('/api/peer/rooms/:code/action', async (req, res) => {
    const code = normalizeRoomCode(req.params.code);
    const body = req.body || {};
    if (body.type === 'join') {
      const requestedId = String(body.clientId || '').trim().slice(0, 64);
      const providedToken = String(body.sessionToken || '').trim();
      const name = String(body.name || 'Participant').trim().slice(0, 40) || 'Participant';
      const role: 'teacher' | 'student' = body.role === 'teacher' ? 'teacher' : 'student';

      const mutation = await peerCoordinator.withRoomMutation(
        code,
        { createIfMissing: true, defaultTopic: body.topic, defaultSubject: body.subject },
        (room) => {
          const wasEmpty = room.participants.length === 0;
          if (wasEmpty && body.topic) {
            room.topic = String(body.topic).trim().slice(0, 80) || room.topic;
          }
          const existing = requestedId ? room.participants.find((p) => p.clientId === requestedId) : undefined;
          let finalClientId = requestedId || `p_${crypto.randomBytes(6).toString('hex')}`;
          let sessionToken = crypto.randomBytes(12).toString('hex');
          let reconnected = false;

          if (existing) {
            if (providedToken && existing.sessionToken === providedToken) {
              reconnected = true;
              sessionToken = existing.sessionToken;
              existing.name = name;
              existing.role = role;
              existing.lastSeenAt = Date.now();
              existing.instanceId = peerCoordinator.instanceId;
            } else {
              finalClientId = `p_${crypto.randomBytes(6).toString('hex')}`;
              room.participants.push({
                clientId: finalClientId,
                name,
                role,
                handRaised: false,
                joinedAt: Date.now(),
                lastSeenAt: Date.now(),
                instanceId: peerCoordinator.instanceId,
                sessionToken,
              });
            }
          } else {
            room.participants.push({
              clientId: finalClientId,
              name,
              role,
              handRaised: false,
              joinedAt: Date.now(),
              lastSeenAt: Date.now(),
              instanceId: peerCoordinator.instanceId,
              sessionToken,
            });
          }

          if (!room.currentPresenterId && role === 'teacher') {
            room.currentPresenterId = finalClientId;
          }
          if (!reconnected) {
            room.messages.push({
              id: `sys_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
              senderId: 'system',
              senderName: 'Classroom',
              senderRole: 'system',
              text: `${name} joined as ${role}.`,
              timestamp: Date.now(),
              timeLabel: formatTimeLabel(),
            });
          }
          const snapshot = toPublicRoomSnapshot(room);
          return {
            result: { finalClientId, sessionToken, reconnected },
            broadcastPayload: {
              type: 'room:state',
              state: snapshot,
              event: { kind: reconnected ? 'user:reconnected' : 'user:joined', clientId: finalClientId, name, role },
            },
          };
        }
      );

      if (!mutation) return res.status(500).json({ error: 'Unable to join room.' });
      if (mutation.event) sendToLocalRoom(code, mutation.event.payload);
      return res.json({
        type: 'room:joined',
        clientId: mutation.result.finalClientId,
        sessionToken: mutation.result.sessionToken,
        instanceId: peerCoordinator.instanceId,
        syncMode: peerCoordinator.getEffectiveSyncMode(),
        reconnected: mutation.result.reconnected,
        state: mutation.snapshot,
      });
    }

    const clientId = String(body.clientId || '').trim();
    if (!clientId) return res.status(400).json({ error: 'clientId required' });
    const out = await applyPeerRoomAction(code, clientId, body);
    if (!out.ok) return res.status(404).json({ error: out.error || 'Session not active.' });
    res.json({ ok: true, state: out.snapshot });
  });

  // WebSocket Server mounted cleanly with upgrade routing for /ws/peer, /ws/live, and /ws/stt
  const peerWss = new WebSocketServer({ noServer: true });
  const liveWss = new WebSocketServer({ noServer: true });
  const sttWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const urlPath = (request.url || '').split('?')[0];
    if (urlPath === '/ws/peer') {
      peerWss.handleUpgrade(request, socket, head, (ws) => {
        peerWss.emit('connection', ws, request);
      });
    } else if (urlPath === '/ws/live') {
      liveWss.handleUpgrade(request, socket, head, (ws) => {
        liveWss.emit('connection', ws, request);
      });
    } else if (urlPath === '/ws/stt') {
      sttWss.handleUpgrade(request, socket, head, (ws) => {
        sttWss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  // ---------------------------------------------------------------------------
  // STREAMING GOOGLE CLOUD SPEECH-TO-TEXT V2 BRIDGE (/ws/stt)
  // Active primary streaming engine whenever speech.googleapis.com is enabled.
  // ---------------------------------------------------------------------------
  sttWss.on('connection', (clientWs: WebSocket) => {
    let closed = false;
    let recognizeStream: any = null;
    let rolloverTimer: ReturnType<typeof setTimeout> | null = null;
    let activeLocale = STT_RECOMMENDED_CLOUD_LOCALE;
    let activeProjectId = PROJECT_ID;
    let activeLocation = GCP_SPEECH_LOCATION;

    const sendClient = (payload: any) => {
      if (!closed && clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const closeSpeechStream = () => {
      if (rolloverTimer) {
        clearTimeout(rolloverTimer);
        rolloverTimer = null;
      }
      if (recognizeStream) {
        try {
          recognizeStream.end();
        } catch {}
        recognizeStream = null;
      }
    };

    const openSpeechStream = () => {
      closeSpeechStream();
      const client = getCloudSpeechClient();
      const model = activeLocation === 'global' ? 'long' : 'chirp_2';
      const locales = [
        activeLocale,
        ...STT_CLOUD_LOCALE_FALLBACKS.filter((l) => l !== activeLocale),
      ];

      recognizeStream = client._streamingRecognize();
      recognizeStream.on('data', (resp: any) => {
        if (closed) return;
        const results = Array.isArray(resp?.results) ? resp.results : [];
        for (const r of results) {
          const alt = r?.alternatives?.[0];
          const text = String(alt?.transcript || '').trim();
          if (!text) continue;
          sendClient({
            type: r?.isFinal ? 'final' : 'interim',
            text,
            confidence: typeof alt?.confidence === 'number' ? alt.confidence : 0,
            engine: 'cloud-speech-v2',
            locale: r?.languageCode || activeLocale,
          });
        }
      });

      recognizeStream.on('error', (err: any) => {
        if (closed) return;
        const rawMsg = String(err?.details || err?.message || '');
        const unavailable =
          err?.code === 7 ||
          err?.code === 16 ||
          /SERVICE_DISABLED|PERMISSION_DENIED|UNAUTHENTICATED/i.test(rawMsg);
        sendClient({
          type: 'fallback',
          reason: unavailable ? 'cloud_v2_unavailable' : 'cloud_v2_error',
          detail: unavailable
            ? 'Cloud Speech-to-Text V2 is unavailable on this project; switching to Gemini Audio Transcription / browser fallback.'
            : 'Cloud Speech-to-Text V2 stream interrupted; switching to fallback.',
        });
        closeSpeechStream();
      });

      recognizeStream.on('end', () => {
        if (!closed && recognizeStream) {
          recognizeStream = null;
        }
      });

      // Send initial V2 streaming recognition configuration with adaptation phrase hints
      recognizeStream.write({
        recognizer: `projects/${activeProjectId}/locations/${activeLocation}/recognizers/_`,
        streamingConfig: {
          config: {
            explicitDecodingConfig: {
              encoding: 'LINEAR16',
              sampleRateHertz: 16000,
              audioChannelCount: 1,
            },
            languageCodes: locales,
            model,
            features: {
              enableAutomaticPunctuation: true,
              enableWordConfidence: true,
            },
            adaptation: {
              phraseSets: [
                {
                  inlinePhraseSet: {
                    phrases: STT_PHRASE_HINTS.map((p) => ({ value: p.value, boost: p.boost })),
                  },
                },
              ],
            },
          },
          streamingFeatures: {
            interimResults: true,
            enableVoiceActivityEvents: true,
            voiceActivityTimeout: {
              speechStartTimeout: { seconds: 8 },
              speechEndTimeout: { seconds: 1, nanos: 0 },
            },
          },
        },
      });

      // Cloud Speech V2 enforces a ~5 minute stream limit; roll over cleanly at 270s
      rolloverTimer = setTimeout(() => {
        if (!closed) {
          openSpeechStream();
        }
      }, 270_000);
    };

    clientWs.on('message', async (raw, isBinary) => {
      if (closed) return;
      if (isBinary) {
        if (recognizeStream) {
          try {
            recognizeStream.write({ audio: Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer) });
          } catch {}
        }
        return;
      }
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'start') {
          const probe = await checkCloudSpeechV2Availability(false);
          if (!probe.available) {
            sendClient({
              type: 'fallback',
              reason: 'cloud_v2_unavailable',
              detail: probe.detail,
            });
            clientWs.close(1000, 'Cloud Speech V2 unavailable');
            return;
          }
          const reqLocale = String(msg.languageCode || '').trim();
          activeLocale = (STT_CLOUD_LOCALE_FALLBACKS as string[]).includes(reqLocale)
            ? (reqLocale as any)
            : STT_RECOMMENDED_CLOUD_LOCALE;
          activeProjectId = probe.projectId;
          activeLocation = probe.location;
          openSpeechStream();
          sendClient({
            type: 'ready',
            engine: 'cloud-speech-v2',
            locale: activeLocale,
            model: probe.model,
            location: activeLocation,
          });
        } else if (msg.type === 'stop') {
          closeSpeechStream();
        }
      } catch {}
    });

    clientWs.on('close', () => {
      closed = true;
      closeSpeechStream();
    });
  });

  // Real Peer Classroom WebSocket Handler (Authoritative Multi-Instance Synchronized)
  peerWss.on('connection', (ws: WebSocket) => {
    const meta = { roomCode: null as string | null, clientId: null as string | null, missedPongs: 0, lastTouchAt: Date.now() };
    socketMeta.set(ws, meta);
    let handledLeave = false;

    ws.on('pong', () => {
      meta.missedPongs = 0;
    });

    ws.on('message', async (data) => {
      try {
        meta.missedPongs = 0;
        const msg = JSON.parse(data.toString());

        if (msg.type === 'ping') {
          const now = Date.now();
          if (meta.roomCode && meta.clientId && now - meta.lastTouchAt > 20_000) {
            meta.lastTouchAt = now;
            await peerCoordinator.withRoomMutation(meta.roomCode, { createIfMissing: false }, (room) => {
              const p = room.participants.find((u) => u.clientId === meta.clientId);
              if (!p) return null;
              p.lastSeenAt = now;
              p.instanceId = peerCoordinator.instanceId;
              return { result: true, emitSnapshot: false, broadcastPayload: null };
            });
          }
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'pong', serverTime: Date.now(), instanceId: peerCoordinator.instanceId }));
          }
          return;
        }

        if (msg.type === 'join') {
          const code = normalizeRoomCode(msg.roomCode);
          const requestedId = String(msg.clientId || '').trim().slice(0, 64);
          const providedToken = String(msg.sessionToken || '').trim();
          const name = String(msg.name || 'Participant').trim().slice(0, 40) || 'Participant';
          const role: 'teacher' | 'student' = msg.role === 'teacher' ? 'teacher' : 'student';

          // If switching rooms on same WS, leave previous room cleanly first
          if (meta.roomCode && meta.clientId && meta.roomCode !== code) {
            await handlePeerDisconnect(meta.roomCode, meta.clientId, ws, 'left');
          }

          const mutation = await peerCoordinator.withRoomMutation(
            code,
            { createIfMissing: true, defaultTopic: msg.topic || 'Loops', defaultSubject: msg.subject || 'Computer Science' },
            (room) => {
              const wasEmpty = room.participants.length === 0;
              if (wasEmpty && msg.topic) {
                const newTopic = String(msg.topic).trim().slice(0, 80);
                if (newTopic) {
                  room.topic = newTopic;
                  if (room.slides?.[0] && /— Overview$/i.test(room.slides[0].title)) {
                    room.slides[0].title = `${newTopic} — Overview`;
                    if (room.slideIndex === 0) room.slideTitle = room.slides[0].title;
                  }
                }
              }

              const existing = requestedId ? room.participants.find((p) => p.clientId === requestedId) : undefined;
              let finalClientId = requestedId || `p_${crypto.randomBytes(6).toString('hex')}`;
              let sessionToken = crypto.randomBytes(12).toString('hex');
              let reconnected = false;

              if (existing) {
                if (providedToken && existing.sessionToken === providedToken) {
                  reconnected = true;
                  sessionToken = existing.sessionToken;
                  existing.name = name;
                  existing.role = role;
                  existing.lastSeenAt = Date.now();
                  existing.instanceId = peerCoordinator.instanceId;
                } else {
                  // Prevent participant ID collision across independent tabs/devices
                  finalClientId = `p_${crypto.randomBytes(6).toString('hex')}`;
                  room.participants.push({
                    clientId: finalClientId,
                    name,
                    role,
                    handRaised: false,
                    joinedAt: Date.now(),
                    lastSeenAt: Date.now(),
                    instanceId: peerCoordinator.instanceId,
                    sessionToken,
                  });
                }
              } else {
                room.participants.push({
                  clientId: finalClientId,
                  name,
                  role,
                  handRaised: false,
                  joinedAt: Date.now(),
                  lastSeenAt: Date.now(),
                  instanceId: peerCoordinator.instanceId,
                  sessionToken,
                });
              }

              if (!room.currentPresenterId && role === 'teacher') {
                room.currentPresenterId = finalClientId;
              }

              if (!reconnected) {
                room.messages.push({
                  id: `sys_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
                  senderId: 'system',
                  senderName: 'Classroom',
                  senderRole: 'system',
                  text: `${name} joined as ${role}.`,
                  timestamp: Date.now(),
                  timeLabel: formatTimeLabel(),
                });
              }

              const snapshot = toPublicRoomSnapshot(room);
              return {
                result: { finalClientId, sessionToken, reconnected },
                broadcastPayload: {
                  type: 'room:state',
                  state: snapshot,
                  event: {
                    kind: reconnected ? 'user:reconnected' : 'user:joined',
                    clientId: finalClientId,
                    name,
                    role,
                  },
                },
              };
            }
          );

          if (!mutation) {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'room:error', error: 'Unable to join classroom room.' }));
            }
            return;
          }

          const { finalClientId, sessionToken, reconnected } = mutation.result;
          let sockMap = localRoomSockets.get(code);
          if (!sockMap) {
            sockMap = new Map();
            localRoomSockets.set(code, sockMap);
          }
          const prevLocalWs = sockMap.get(finalClientId);
          if (prevLocalWs && prevLocalWs !== ws) {
            try {
              prevLocalWs.close(4001, 'Superseded by reconnected socket');
            } catch {}
          }
          sockMap.set(finalClientId, ws);
          meta.roomCode = code;
          meta.clientId = finalClientId;
          meta.lastTouchAt = Date.now();
          handledLeave = false;

          // Authoritative server membership acknowledgment sent directly to joining client
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: 'room:joined',
                clientId: finalClientId,
                sessionToken,
                instanceId: peerCoordinator.instanceId,
                syncMode: peerCoordinator.getEffectiveSyncMode(),
                reconnected,
                state: mutation.snapshot,
              })
            );
          }

          // Broadcast updated participant list & notification to all other sockets in this room
          if (mutation.event) {
            sendToLocalRoom(code, mutation.event.payload, ws);
          }
          return;
        }

        if (!meta.roomCode || !meta.clientId) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'room:error', error: 'Not joined to a room yet.' }));
          }
          return;
        }

        if (msg.type === 'leave') {
          handledLeave = true;
          const rCode = meta.roomCode;
          const cId = meta.clientId;
          meta.roomCode = null;
          meta.clientId = null;
          await handlePeerDisconnect(rCode, cId, ws, 'left');
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'room:left', roomCode: rCode }));
          }
          return;
        }

        await applyPeerRoomAction(meta.roomCode, meta.clientId, msg, ws);
      } catch (e) {
        console.error('[PeerWS] message error', e);
      }
    });

    ws.on('close', () => {
      if (!handledLeave && meta.roomCode && meta.clientId) {
        const rCode = meta.roomCode;
        const cId = meta.clientId;
        meta.roomCode = null;
        meta.clientId = null;
        void handlePeerDisconnect(rCode, cId, ws, 'disconnected');
      }
    });
  });

  // ---------------------------------------------------------------------------
  // PERSISTENT BIDIRECTIONAL GEMINI LIVE CLASSROOM BRIDGE (gemini-4-live)
  // One coordinated Live session per classroom: continuous 16kHz PCM audio in,
  // native 24kHz PCM audio out, real server-side barge-in (interrupted),
  // live input/output transcriptions, and tool-driven active student state.
  // Avoids exhausted gemini-helium (20 RPD) and separate cloud TTS (10 RPD).
  // ---------------------------------------------------------------------------
  const updateClassroomStateTool = {
    name: 'update_classroom_state',
    description:
      'Call right before responding aloud or raising a hand to identify which single student (zahid, sara, or ahmed) is acting, their reaction, and understanding delta.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        speakerId: { type: Type.STRING, description: 'zahid, sara, or ahmed' },
        action: { type: Type.STRING, description: 'speak, raise_hand, or acknowledge' },
        reaction: {
          type: Type.STRING,
          description: 'listening, confused, curious, understood, mistake, volunteering, or aha',
        },
        understandingDelta: { type: Type.INTEGER, description: 'Change from -10 to 15' },
        handRaiseReason: { type: Type.STRING, description: 'Short reason if raising hand' },
      },
      required: ['speakerId', 'action', 'reaction'],
    },
  };

  liveWss.on('connection', (clientWs: WebSocket) => {
    if (!LIVE_VOICE_ENABLED) {
      try {
        clientWs.send(
          JSON.stringify({
            type: 'status',
            status: 'disconnected',
            message: 'Live voice is temporarily disabled. Text-based classroom mode is active.',
          })
        );
        clientWs.close(1000, 'Live voice temporarily disabled');
      } catch {}
      return;
    }
    let liveSession: any = null;
    let sessionOpen = false;
    let connecting = false;
    let closed = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let currentTurnSpeakerId = 'zahid';
    let lockedTargetId: string | null = null;
    let activeStudentIds: string[] = ['zahid', 'sara', 'ahmed'];
    let sessionLanguage = 'English';
    let outTranscriptBuf = '';
    let inTranscriptBuf = '';

    const sendClient = (payload: any) => {
      if (!closed && clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const cleanupLive = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (liveSession) {
        try {
          liveSession.close();
        } catch {}
        liveSession = null;
      }
      if (sessionOpen) {
        sessionOpen = false;
        activeLiveSessions = Math.max(0, activeLiveSessions - 1);
      }
      connecting = false;
    };

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        sendClient({ type: 'status', status: 'disconnected', message: 'Live session closed after inactivity to save quota.' });
        cleanupLive();
      }, 20 * 60 * 1000);
    };

    clientWs.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString());

        if (msg.type === 'start') {
          // Guard against duplicate start handshakes on the same socket
          if (sessionOpen || connecting) {
            sendClient({ type: 'ready', model: MODEL_LIVE_NATIVE, mode: 'bidirectional-audio', reused: true });
            return;
          }

          if (!process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY === 'MY_GEMINI_API_KEY') {
            sendClient({
              type: 'status',
              status: 'quota_exhausted',
              message: 'GEMINI_API_KEY is not configured. Using offline state.',
            });
            return;
          }

          const liveState = getEffectiveModelState(MODEL_LIVE_NATIVE);
          if (liveState.state === 'quota_exhausted') {
            sendClient({
              type: 'status',
              status: 'quota_exhausted',
              message: liveState.reason || `Daily quota exhausted for ${MODEL_LIVE_NATIVE}. Switched to ${MODEL_TEXT} text mode.`,
            });
            sendClient({ type: 'fallback', mode: 'text', reason: 'daily_quota' });
            return;
          }

          connecting = true;
          sendClient({ type: 'status', status: 'reconnecting', message: 'Connecting persistent Live audio session…' });

          const {
            topic = 'Programming',
            subject = 'Computer Science',
            difficulty = 'Beginner',
            activeStudents = [],
            leadVoice = 'Puck',
          } = msg;

          if (Array.isArray(activeStudents) && activeStudents.length > 0) {
            activeStudentIds = activeStudents.map((s: any) => String(s.id || '').toLowerCase()).filter(Boolean);
            currentTurnSpeakerId = activeStudentIds[0] || 'zahid';
          }
          lockedTargetId = null;

          const validVoices = new Set(['Puck', 'Charon', 'Kore', 'Zephyr', 'Fenrir']);
          const voiceName = validVoices.has(String(leadVoice)) ? String(leadVoice) : 'Puck';
          const rosterText = Array.isArray(activeStudents) && activeStudents.length > 0
            ? activeStudents.map((s: any) => `${s.id} (${s.name}: ${s.role || 'student'}, understanding ${s.understanding ?? 35}%)`).join('; ')
            : 'zahid (Zahid: beginner who needs simple analogies); sara (Sara: curious student who asks smart edge-case questions); ahmed (Ahmed: engaged student who occasionally makes realistic mistakes)';

          sessionLanguage = 'English';
          const langRule = 'LANGUAGE RULE (ENGLISH ONLY): Always listen and respond strictly in clear, natural, concise conversational English.';

          const systemInstruction = `You are a single coordinated virtual classroom of real university students listening live to a human teacher in TeachRelay.
Subject: ${subject} | Topic: ${topic} | Level: ${difficulty}.
Students: ${rosterText}.
${langRule}

NATURAL REAL-TIME CLASSROOM RULES:
1. LISTEN PROGRESSIVELY while the teacher explains. Do NOT interrupt mid-sentence or talk after every sentence. Stay silent while listening intently.
2. When you DO react (genuine confusion, brief acknowledgment when understood, volunteering to answer a class question, or immediately when called by name), call update_classroom_state FIRST with the single student speaking (zahid, sara, or ahmed), their reaction, and understandingDelta.
3. Keep spoken replies ultra-concise (1 short sentence, max ~18 words). Only ONE student speaks at a time.
4. NEVER introduce yourself or say your name prefix (NEVER say "Zahid here", "Sara here", "Ahmed here", "This is Zahid"). Speak directly like a real student in class.
5. Personalities:
   - zahid: beginner, loves everyday analogies, asks simply when jargon is skipped.
   - sara: curious, asks smart "why" or edge-case questions.
   - ahmed: engaged, summarizes aloud and occasionally makes realistic conceptual mistakes (off-by-one, = vs ==, missing base case).
6. If the teacher corrects a misconception or answers a student's question, the SAME student briefly acknowledges whether it cleared up their confusion or asks one short follow-up.
7. STRICT TARGETING: When the teacher names a specific student (zahid, sara, or ahmed), ONLY that exact student may call update_classroom_state and respond. Never substitute another student. During follow-up questions with no new name, keep the same student responding until the teacher names someone else or asks the whole class.`;

          const connectStart = Date.now();
          try {
            liveSession = await liveAi.live.connect({
              model: MODEL_LIVE_NATIVE,
              config: {
                responseModalities: [Modality.AUDIO],
                speechConfig: {
                  voiceConfig: { prebuiltVoiceConfig: { voiceName } },
                },
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                proactivity: { proactiveAudio: true },
                tools: [{ functionDeclarations: [updateClassroomStateTool] }],
                systemInstruction,
              },
              callbacks: {
                onopen: () => {
                  // Wait for live.connect() promise assignment below before signaling ready
                },
                onmessage: (message: any) => {
                  if (closed) return;
                  resetIdleTimer();

                  // Real-time speaker / hand-raise / reaction tool call with strict targeting validation
                  const calls = message.toolCall?.functionCalls;
                  if (Array.isArray(calls) && calls.length > 0) {
                    const responses = calls.map((fc: any) => {
                      if (fc.name === 'update_classroom_state' && fc.args) {
                        const rawSid = String(fc.args.speakerId || '').toLowerCase();
                        const reportedId = activeStudentIds.includes(rawSid)
                          ? rawSid
                          : activeStudentIds.find((id) => rawSid.includes(id)) || activeStudentIds[0] || 'zahid';

                        if (lockedTargetId && reportedId !== lockedTargetId) {
                          // Reject wrong speaker and force correction to the addressed student!
                          outTranscriptBuf = '';
                          currentTurnSpeakerId = lockedTargetId;
                          sendClient({
                            type: 'studentState',
                            speakerId: lockedTargetId,
                            correctedFrom: reportedId,
                            action: String(fc.args.action || 'speak'),
                            reaction: String(fc.args.reaction || 'curious'),
                            understandingDelta: Number(fc.args.understandingDelta) || 0,
                            handRaiseReason: fc.args.handRaiseReason ? String(fc.args.handRaiseReason) : undefined,
                          });
                          return {
                            id: fc.id,
                            name: fc.name,
                            response: {
                              ok: false,
                              error: `WRONG_SPEAKER: Only "${lockedTargetId}" was addressed by the teacher. Do NOT speak as "${reportedId}". Speak strictly as "${lockedTargetId}".`,
                              requiredSpeakerId: lockedTargetId,
                            },
                          };
                        }

                        currentTurnSpeakerId = lockedTargetId || reportedId;
                        sendClient({
                          type: 'studentState',
                          speakerId: currentTurnSpeakerId,
                          action: String(fc.args.action || 'speak'),
                          reaction: String(fc.args.reaction || 'curious'),
                          understandingDelta: Number(fc.args.understandingDelta) || 0,
                          handRaiseReason: fc.args.handRaiseReason ? String(fc.args.handRaiseReason) : undefined,
                        });
                      }
                      return { id: fc.id, name: fc.name, response: { ok: true, speakerId: currentTurnSpeakerId } };
                    });
                    try {
                      liveSession?.sendToolResponse({ functionResponses: responses });
                    } catch {}
                  }

                  const sc = message.serverContent;
                  if (!sc) return;

                  if (sc.interrupted) {
                    outTranscriptBuf = '';
                    sendClient({ type: 'interrupted' });
                    sendClient({ type: 'status', status: 'listening' });
                    return;
                  }

                  if (sc.interimInputTranscription?.text) {
                    const interimText = String(sc.interimInputTranscription.text);
                    const targetFromInterim = detectTargetedStudent(interimText, activeStudentIds);
                    if (targetFromInterim) {
                      lockedTargetId = targetFromInterim;
                      currentTurnSpeakerId = targetFromInterim;
                      sendClient({ type: 'targetLocked', speakerId: targetFromInterim });
                    } else if (isWholeClassPrompt(interimText)) {
                      lockedTargetId = null;
                      sendClient({ type: 'targetLocked', speakerId: null });
                    }
                    sendClient({
                      type: 'interimTranscript',
                      text: interimText,
                    });
                  }

                  if (sc.inputTranscription?.text) {
                    const chunk = String(sc.inputTranscription.text);
                    inTranscriptBuf += chunk;
                    const targetFromChunk = detectTargetedStudent(chunk, activeStudentIds);
                    if (targetFromChunk) {
                      lockedTargetId = targetFromChunk;
                      currentTurnSpeakerId = targetFromChunk;
                      sendClient({ type: 'targetLocked', speakerId: targetFromChunk });
                    } else if (isWholeClassPrompt(chunk)) {
                      lockedTargetId = null;
                      sendClient({ type: 'targetLocked', speakerId: null });
                    } else {
                      const targetFromBuf = detectTargetedStudent(inTranscriptBuf, activeStudentIds);
                      if (targetFromBuf) {
                        lockedTargetId = targetFromBuf;
                        currentTurnSpeakerId = targetFromBuf;
                        sendClient({ type: 'targetLocked', speakerId: targetFromBuf });
                      } else if (isWholeClassPrompt(inTranscriptBuf)) {
                        lockedTargetId = null;
                        sendClient({ type: 'targetLocked', speakerId: null });
                      }
                    }
                    sendClient({
                      type: 'inputTranscript',
                      text: chunk,
                    });
                  }

                  if (sc.outputTranscription?.text) {
                    const validatedSid = lockedTargetId || currentTurnSpeakerId;
                    currentTurnSpeakerId = validatedSid;
                    outTranscriptBuf += sc.outputTranscription.text;
                    sendClient({
                      type: 'outputTranscriptDelta',
                      speakerId: validatedSid,
                      text: String(sc.outputTranscription.text),
                    });
                  }

                  const parts = sc.modelTurn?.parts || [];
                  for (const part of parts) {
                    if (part.inlineData?.data) {
                      sendClient({
                        type: 'audio',
                        speakerId: lockedTargetId || currentTurnSpeakerId,
                        data: part.inlineData.data,
                        mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000',
                      });
                    }
                  }

                  if (sc.turnComplete) {
                    const finalSid = lockedTargetId || currentTurnSpeakerId;
                    const displayOut = stripStudentIntro(outTranscriptBuf);
                    if (displayOut) {
                      sendClient({
                        type: 'outputTranscriptFinal',
                        speakerId: finalSid,
                        lockedTargetId,
                        text: displayOut,
                      });
                    }
                    if (inTranscriptBuf.trim()) {
                      sendClient({
                        type: 'inputTranscriptFinal',
                        text: inTranscriptBuf.trim(),
                        targetedSpeakerId: lockedTargetId,
                      });
                      inTranscriptBuf = '';
                    }
                    outTranscriptBuf = '';
                    sendClient({ type: 'turnComplete', speakerId: finalSid });
                    sendClient({ type: 'status', status: 'listening' });
                  }
                },
                onerror: (err: any) => {
                  const c = classifyGeminiError(err, MODEL_LIVE_NATIVE);
                  if (c.kind === 'daily_quota') {
                    sendClient({ type: 'status', status: 'quota_exhausted', message: c.message });
                    sendClient({ type: 'fallback', mode: 'text', reason: 'daily_quota' });
                  } else if (c.kind === 'rate_limit') {
                    sendClient({ type: 'status', status: 'rate_limited', message: c.message, retryAfterMs: c.retryDelayMs });
                  } else {
                    sendClient({ type: 'error', message: c.message });
                  }
                },
                onclose: (evt: any) => {
                  const wasOpen = sessionOpen;
                  cleanupLive();
                  if (!closed) {
                    const reason = String(evt?.reason || '');
                    const c = reason ? classifyGeminiError({ message: reason }, MODEL_LIVE_NATIVE) : null;
                    if (c?.kind === 'daily_quota') {
                      sendClient({ type: 'status', status: 'quota_exhausted', message: c.message });
                      sendClient({ type: 'fallback', mode: 'text', reason: 'daily_quota' });
                    } else if (wasOpen) {
                      sendClient({ type: 'closed', code: evt?.code, reason });
                    }
                  }
                },
              },
            });
            if (closed) {
              try {
                liveSession?.close();
              } catch {}
              liveSession = null;
              connecting = false;
              return;
            }
            sessionOpen = true;
            connecting = false;
            activeLiveSessions += 1;
            resetIdleTimer();
            modelHealth[MODEL_LIVE_NATIVE] = { state: 'available' };
            sendClient({
              type: 'ready',
              model: MODEL_LIVE_NATIVE,
              mode: 'bidirectional-audio',
              voice: voiceName,
              connectMs: Date.now() - connectStart,
              duplexNote: 'Single persistent gemini-4-live channel (zero separate TTS quota used).',
            });
            sendClient({ type: 'status', status: 'listening' });
          } catch (connectErr: any) {
            connecting = false;
            const c = classifyGeminiError(connectErr, MODEL_LIVE_NATIVE);
            if (c.kind === 'daily_quota') {
              sendClient({ type: 'status', status: 'quota_exhausted', message: c.message });
              sendClient({ type: 'fallback', mode: 'text', reason: 'daily_quota' });
            } else if (c.kind === 'rate_limit') {
              sendClient({ type: 'status', status: 'rate_limited', message: c.message, retryAfterMs: c.retryDelayMs });
            } else {
              sendClient({ type: 'error', message: c.message || 'Could not establish Gemini Live session.' });
            }
          }
          return;
        }

        if (msg.type === 'audio' && liveSession && sessionOpen && msg.data) {
          resetIdleTimer();
          liveSession.sendRealtimeInput({
            audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' },
          });
          return;
        }

        if (msg.type === 'text' && liveSession && sessionOpen && msg.text) {
          resetIdleTimer();
          const rawText = String(msg.text);
          const explicit = msg.addressedStudent
            ? activeStudentIds.find((id) => id === String(msg.addressedStudent).toLowerCase()) ||
              detectTargetedStudent(String(msg.addressedStudent), activeStudentIds)
            : null;
          const detected = explicit || detectTargetedStudent(rawText, activeStudentIds);

          if (detected) {
            lockedTargetId = detected;
            currentTurnSpeakerId = detected;
            sendClient({ type: 'targetLocked', speakerId: detected });
          } else if (isWholeClassPrompt(rawText)) {
            lockedTargetId = null;
            sendClient({ type: 'targetLocked', speakerId: null });
          }

          const prompt = lockedTargetId
            ? `[STRICT TARGET: ONLY "${lockedTargetId}" was addressed. Call update_classroom_state with speakerId="${lockedTargetId}" and answer strictly as ${lockedTargetId}.] ${rawText}`
            : rawText;
          liveSession.sendClientContent({
            turns: [{ role: 'user', parts: [{ text: prompt }] }],
            turnComplete: true,
          });
          return;
        }

        if (msg.type === 'context' && liveSession && sessionOpen && msg.text) {
          resetIdleTimer();
          liveSession.sendRealtimeInput({
            text: `[Board/code update] ${String(msg.text).slice(0, 800)}`,
          });
          return;
        }

        if (msg.type === 'stop') {
          cleanupLive();
          sendClient({ type: 'status', status: 'disconnected' });
        }
      } catch (err: any) {
        const c = classifyGeminiError(err, MODEL_LIVE_NATIVE);
        sendClient({ type: 'error', message: c.message });
      }
    });

    clientWs.on('close', () => {
      closed = true;
      cleanupLive();
    });
  });

  // ---------------------------------------------------------------------------
  // VITE MIDDLEWARE (Dev) / STATIC SERVING (Prod)
  // ---------------------------------------------------------------------------
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, '..', 'dist');
    const fallbackDist = path.resolve(__dirname, 'dist');
    const staticRoot = fs.existsSync(distDir) ? distDir : fallbackDist;
    app.use(express.static(staticRoot));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(staticRoot, 'index.html'));
    });
  }

  server.on('close', () => {
    clearInterval(peerHeartbeatInterval);
    peerCoordinator.destroy();
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(
      `TeachRelay server listening on http://localhost:${PORT} (instance=${peerCoordinator.instanceId}, peerSync=${peerCoordinator.getEffectiveSyncMode()})`
    );
  });
}

createServer().catch((err) => {
  console.error('Failed to start TeachRelay server:', err);
  process.exit(1);
});

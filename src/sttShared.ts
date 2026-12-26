export type SttLocaleOption = 'en-IN' | 'en-GB' | 'en-US';

export interface SttPhraseHint {
  value: string;
  boost: number;
}

/**
 * Speech adaptation phrase hints shared across Google Cloud Speech-to-Text V2
 * inline PhraseSets, Gemini audio transcription prompts, and browser alternative scoring.
 */
export const STT_PHRASE_HINTS: SttPhraseHint[] = [
  { value: 'real-world example', boost: 16 },
  { value: 'Real-world example', boost: 16 },
  { value: 'conditional statements', boost: 14 },
  { value: 'Conditional statements', boost: 14 },
  { value: 'if', boost: 10 },
  { value: 'elif', boost: 16 },
  { value: 'else', boost: 10 },
  { value: 'Boolean expressions', boost: 14 },
  { value: 'Boolean', boost: 12 },
  { value: 'for loop', boost: 14 },
  { value: 'while loop', boost: 14 },
  { value: 'Zahid', boost: 16 },
  { value: 'Sara', boost: 14 },
  { value: 'Ahmed', boost: 14 },
  { value: 'off-by-one', boost: 12 },
  { value: 'Python', boost: 10 },
  { value: 'indentation', boost: 12 },
  { value: 'syntax error', boost: 10 },
];

export const STT_LOCALE_EVALUATION: Array<{
  locale: SttLocaleOption;
  label: string;
  pakistaniEnglishFit: 'highest' | 'moderate' | 'baseline';
  notes: string;
}> = [
  {
    locale: 'en-IN',
    label: 'English (South Asia / India)',
    pakistaniEnglishFit: 'highest',
    notes:
      'Best acoustic match for Pakistani-accented English (retroflex consonants, vowel cadence, names like Zahid/Ahmed, and syllable-timed rhythm).',
  },
  {
    locale: 'en-GB',
    label: 'English (United Kingdom)',
    pakistaniEnglishFit: 'moderate',
    notes:
      'Strong lexical alignment with Pakistani educational terminology, though slightly less tolerant of South Asian vowel shifts.',
  },
  {
    locale: 'en-US',
    label: 'English (United States)',
    pakistaniEnglishFit: 'baseline',
    notes:
      'Strongest native alignment for US programming terms (elif, Boolean), but highest risk of distorting Pakistani-accented English words.',
  },
];

export const STT_RECOMMENDED_CLOUD_LOCALE: SttLocaleOption = 'en-IN';
export const STT_CLOUD_LOCALE_FALLBACKS: SttLocaleOption[] = ['en-IN', 'en-GB', 'en-US'];

/**
 * Downsamples arbitrary Float32 audio frames to 16kHz Int16 mono PCM cleanly.
 */
export function downsampleFloat32ToInt16(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = 16000
): Int16Array {
  if (inputSampleRate === targetSampleRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputSampleRate / targetSampleRate;
  const newLength = Math.max(1, Math.round(input.length / ratio));
  const result = new Int16Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.min(
      input.length,
      Math.round((offsetResult + 1) * ratio)
    );
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += input[i];
      count += 1;
    }
    const avg = count > 0 ? accum / count : 0;
    const clamped = Math.max(-1, Math.min(1, avg));
    result[offsetResult] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    offsetResult += 1;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

/**
 * Encodes an array of 16kHz Int16 mono PCM chunks into a compact RIFF WAV base64 string.
 */
export function encodeInt16ChunksToWavBase64(
  chunks: Int16Array[],
  sampleRate = 16000
): string {
  let totalSamples = 0;
  for (const ch of chunks) totalSamples += ch.length;

  const dataByteLength = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let writeOffset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      view.setInt16(writeOffset, chunk[i], true);
      writeOffset += 2;
    }
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode.apply(null, Array.from(slice));
  }
  return btoa(binary);
}

const PYTHON_STOPWORDS = new Set([
  'print',
  'input',
  'range',
  'true',
  'false',
  'none',
  'self',
  'with',
  'from',
  'import',
  'pass',
  'data',
  'value',
  'values',
  'item',
  'items',
  'name',
  'test',
  'main',
  'hello',
  'world',
]);

/**
 * Extracts active Python identifiers, keywords, and slide/topic terms for passive
 * STT phrase adaptation without inflating prompt size or inventing words.
 */
export function extractCodeContextHints(
  code: string,
  slideNote = '',
  topic = '',
  maxTerms = 20
): string[] {
  const hints: string[] = [];
  const seen = new Set<string>();
  const addHint = (term: string) => {
    const clean = term.trim();
    if (!clean || clean.length < 2 || clean.length > 32) return;
    const key = clean.toLowerCase();
    if (seen.has(key) || PYTHON_STOPWORDS.has(key)) return;
    seen.add(key);
    hints.push(clean);
  };

  // Topic words first
  for (const w of String(topic || '').split(/[\s,/()-]+/)) {
    if (w.length >= 3) addHint(w);
  }

  // Python function / variable identifiers from workspace code
  const src = String(code || '').slice(0, 2500);
  const defMatches = src.matchAll(/\b(?:def|class)\s+([a-zA-Z_][a-zA-Z0-9_]*)/g);
  for (const m of defMatches) {
    addHint(m[1]);
    for (const part of m[1].split('_')) {
      if (part.length >= 3) addHint(part);
    }
  }

  const kwMatches = src.matchAll(/\b(elif|else|while|for|return|Boolean|range|break|continue|append|lambda|list|dict|tuple|set)\b/gi);
  for (const m of kwMatches) {
    addHint(m[1]);
  }

  const varMatches = src.matchAll(/^\s*([a-zA-Z_][a-zA-Z0-9_]{2,24})\s*=/gm);
  for (const m of varMatches) {
    addHint(m[1]);
  }

  // Slide notes
  for (const w of String(slideNote || '').slice(0, 400).split(/[\s,;:.()]+/)) {
    if (/^[a-zA-Z_][a-zA-Z0-9_-]{2,24}$/.test(w)) {
      addHint(w);
    }
  }

  return hints.slice(0, maxTerms);
}


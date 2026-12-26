import { SessionLanguage } from './types';

// Modular feature flags:
// - MIC_STT_ENABLED enables continuous English browser Speech-to-Text input.
// - STUDENT_TTS_ENABLED enables automatic student voice playback AFTER full text generation.
// - LIVE_VOICE_ENABLED controls Gemini Live API (/ws/live) — remains disabled.
export const MIC_STT_ENABLED = true;
export const STUDENT_TTS_ENABLED = true;
export const LIVE_VOICE_ENABLED = false;

// Ordered BCP-47 English STT locales tuned for Pakistani-accented English with automatic fallback.
export const STT_ENGLISH_LOCALES = ['en-PK', 'en-IN', 'en-US'] as const;

export interface StudentVoicePreferences {
  english: Record<string, string>;
}

export type VoiceGender = 'male' | 'female' | 'unknown';

export interface ClassifiedVoice {
  voice: SpeechSynthesisVoice;
  gender: VoiceGender;
  isEnglish: boolean;
  isNaturalEnglishRegion: boolean;
  qualityScore: number;
}

export interface StudentVoiceAssignment {
  studentId: string;
  voice?: SpeechSynthesisVoice;
  voiceName: string;
  voiceLang: string;
  gender: VoiceGender;
  desiredGender: 'male' | 'female';
  genderMatched: boolean;
  isSharedFallback: boolean;
  pitch: number;
  rate: number;
  isManualOverride: boolean;
  warning?: string;
}

export interface VoiceInventorySummary {
  total: number;
  maleCount: number;
  femaleCount: number;
  englishCount: number;
  englishMaleCount: number;
  englishFemaleCount: number;
  limitationEnglish: string | null;
}

// Explicit female voice names/indicators (checked BEFORE male so "female" never matches "male")
const FEMALE_PATTERNS =
  /\b(female|woman|girl|samantha|victoria|karen|zira|aria|jenny|sonia|moira|tessa|fiona|hazel|libby|natasha|eva|susan|alice|ellen|nora|emma|ava|mia|chloe|olivia|sophia|emily|grace|claire|anna|kate|laura|linda|mary|nancy|helen|katherine|catherine|michelle|rachel|rebecca|stephanie|allison|amanda|ashley|brittany|cortana|serena|martha|flo|grandma|sandy|shelley|zoe|kathy|vicki|princess|agnes|sara|sarah)\b|google us english|google uk english female/i;

// Explicit male voice names/indicators
const MALE_PATTERNS =
  /\b(male|man|boy|daniel|david|george|mark|alex|fred|rishi|guy|ryan|christopher|eric|roger|aaron|matthew|tom|oliver|brian|andrew|arthur|liam|davis|james|john|michael|richard|robert|william|steven|paul|peter|edward|henry|thomas|charles|anthony|kevin|jason|joseph|adam|benjamin|jacob|ethan|noah|lucas|jack|samuel|nathan|dylan|connor|sean|nick|gordon|lee|evan|reed|rocko|grandpa|eddy|albert|ralph|bruce|junior|conrad|puck|charon|fenrir|orus|bobby|tony|brandon|luke|sam|zahid)\b|google uk english male/i;

const YOUNG_MALE_PREF =
  /\b(aaron|matthew|oliver|liam|ryan|brian|andrew|davis|alex|rishi|nathan|ethan|lucas|noah|dylan|connor|sean|evan|luke)\b/i;

const MATURE_MALE_PREF =
  /\b(daniel|david|george|mark|guy|christopher|eric|roger|fred|thomas|richard|robert|william|charles|edward|henry|google uk english male)\b/i;

const FRIENDLY_FEMALE_PREF =
  /\b(samantha|aria|jenny|sonia|victoria|karen|zira|hazel|libby|natasha|google uk english female|google us english|emma|ava|mia|olivia|sophia|grace|claire)\b/i;

export const DESIRED_GENDER: Record<string, 'male' | 'female'> = {
  zahid: 'male',
  ahmed: 'male',
  sara: 'female',
};

export const VOICE_ROLE_LABEL: Record<string, string> = {
  zahid: 'Young, friendly male English voice',
  ahmed: 'Mature, deeper male English voice',
  sara: 'Natural, friendly female English voice',
};

export function normalizeLanguage(_lang?: string | undefined | null): SessionLanguage {
  return 'English';
}

export function getBrowserVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  try {
    return window.speechSynthesis.getVoices() || [];
  } catch {
    return [];
  }
}

export function classifyVoice(voice: SpeechSynthesisVoice): ClassifiedVoice {
  const name = `${voice.name || ''} ${voice.voiceURI || ''}`;
  const lang = (voice.lang || '').toLowerCase();

  let gender: VoiceGender = 'unknown';
  if (FEMALE_PATTERNS.test(name)) {
    gender = 'female';
  } else if (MALE_PATTERNS.test(name)) {
    gender = 'male';
  }

  const isEnglish = /^en\b/i.test(lang);
  const isNaturalEnglishRegion = /^en[-_](us|gb|au|ca|nz|ie|in|pk)\b/i.test(lang);

  let qualityScore = 0;
  if (/natural|neural|online|enhanced|premium/i.test(name)) qualityScore += 45;
  else if (/microsoft|apple|siri|google/i.test(name)) qualityScore += 22;
  if (!voice.localService) qualityScore += 6;

  return {
    voice,
    gender,
    isEnglish,
    isNaturalEnglishRegion,
    qualityScore,
  };
}

export function scoreVoiceForStudent(cv: ClassifiedVoice, studentId: string): number {
  const id = studentId.toLowerCase();
  const desired = DESIRED_GENDER[id] || 'male';
  let score = cv.qualityScore;

  // Hard gender preference — never let female voices beat male voices for Zahid/Ahmed (or vice versa)
  if (cv.gender === desired) {
    score += 500;
  } else if (cv.gender === 'unknown') {
    score += 100;
  } else {
    score -= 1000;
  }

  if (cv.isNaturalEnglishRegion) score += 200;
  else if (cv.isEnglish) score += 160;
  else score -= 400;

  // Personality / age timbre matching
  const name = cv.voice.name || '';
  if (id === 'zahid' && YOUNG_MALE_PREF.test(name)) score += 60;
  if (id === 'ahmed' && MATURE_MALE_PREF.test(name)) score += 60;
  if (id === 'sara' && FRIENDLY_FEMALE_PREF.test(name)) score += 60;

  return score;
}

export function getVoiceInventorySummary(voices: SpeechSynthesisVoice[]): VoiceInventorySummary {
  const classified = voices.map(classifyVoice);
  const male = classified.filter((c) => c.gender === 'male');
  const female = classified.filter((c) => c.gender === 'female');
  const english = classified.filter((c) => c.isEnglish);
  const englishMaleCount = english.filter((c) => c.gender === 'male').length;
  const englishFemaleCount = english.filter((c) => c.gender === 'female').length;

  let limitationEnglish: string | null = null;
  if (voices.length === 0) {
    limitationEnglish =
      'No browser speech voices detected yet. Distinct student audio will activate once voices finish loading.';
  } else if (english.length === 0) {
    limitationEnglish =
      'No English browser speech voices were detected on this device; falling back to available system voices.';
  } else if (englishMaleCount === 0 && male.length === 0) {
    limitationEnglish =
      'No distinct male English voices are installed in this browser/OS. Zahid and Ahmed are sharing an available fallback voice with subtle pitch and rate distinction.';
  } else if (englishMaleCount === 1 || (englishMaleCount === 0 && male.length === 1)) {
    limitationEnglish =
      'Only 1 male voice is installed in this browser/OS. Zahid and Ahmed share it with subtle pitch and rate differences.';
  } else if (englishFemaleCount === 0 && female.length === 0) {
    limitationEnglish =
      'No female English voice is installed in this browser/OS. Sara is using an available fallback voice.';
  }

  return {
    total: voices.length,
    maleCount: male.length,
    femaleCount: female.length,
    englishCount: english.length,
    englishMaleCount,
    englishFemaleCount,
    limitationEnglish,
  };
}

export function resolveAllStudentVoices(
  voices: SpeechSynthesisVoice[],
  _language: SessionLanguage = 'English',
  preferences?: StudentVoicePreferences
): Record<string, StudentVoiceAssignment> {
  const langPrefs = preferences?.english;
  const classified = voices.map(classifyVoice);
  const used = new Set<string>();
  const result: Record<string, StudentVoiceAssignment> = {};

  const order = ['ahmed', 'zahid', 'sara']; // Assign mature male first, then young male, then female

  // Honor explicit manual preferences saved in Settings
  for (const id of order) {
    const manualUri = langPrefs?.[id];
    if (manualUri) {
      const found = classified.find((c) => c.voice.voiceURI === manualUri);
      if (found) {
        used.add(found.voice.voiceURI);
        result[id] = buildAssignment(id, found, true, false);
      }
    }
  }

  // Prefer English voices; only use full list if zero English voices exist
  const englishPool = classified.filter((c) => c.isEnglish);
  const compatiblePool = englishPool.length > 0 ? englishPool : classified;

  for (const id of order) {
    if (result[id]) continue;
    const candidates = [...compatiblePool].sort(
      (a, b) => scoreVoiceForStudent(b, id) - scoreVoiceForStudent(a, id)
    );
    const desired = DESIRED_GENDER[id] || 'male';

    const chosen =
      candidates.find((c) => !used.has(c.voice.voiceURI) && c.gender === desired) ||
      candidates.find((c) => c.gender === desired) ||
      candidates.find((c) => !used.has(c.voice.voiceURI)) ||
      candidates[0];

    const isSharedFallback = Boolean(chosen && used.has(chosen.voice.voiceURI));
    if (chosen) used.add(chosen.voice.voiceURI);
    result[id] = buildAssignment(id, chosen, false, isSharedFallback);
  }

  return result;
}

function buildAssignment(
  studentId: string,
  cv: ClassifiedVoice | undefined,
  isManualOverride: boolean,
  isSharedFallback: boolean
): StudentVoiceAssignment {
  const id = studentId.toLowerCase();
  const desiredGender = DESIRED_GENDER[id] || 'male';
  const gender: VoiceGender = cv?.gender || 'unknown';
  const genderMatched = gender === desiredGender;

  // Natural pitch & rate tailored to each student's persona
  let pitch = 1.0;
  let rate = 1.0;
  if (id === 'ahmed') {
    pitch = genderMatched ? 0.92 : 0.88;
    rate = 0.96;
  } else if (id === 'zahid') {
    pitch = genderMatched ? 1.05 : 1.02;
    rate = 1.02;
  } else {
    // Sara
    pitch = genderMatched ? 1.04 : 1.08;
    rate = 1.0;
  }

  let warning: string | undefined;
  if (!cv) {
    warning = 'No English browser voice available on this device.';
  } else if (!cv.isEnglish) {
    warning = `No English voice available — falling back to ${cv.voice.name} (${cv.voice.lang}).`;
  } else if (!genderMatched) {
    warning =
      desiredGender === 'male'
        ? `No English male voice found — falling back to ${cv.voice.name}.`
        : `No English female voice found — falling back to ${cv.voice.name}.`;
  } else if (isSharedFallback) {
    warning = `Sharing ${cv.voice.name} with subtle pitch/rate variation because only one distinct ${desiredGender} English voice is available.`;
  }

  return {
    studentId: id,
    voice: cv?.voice,
    voiceName: cv?.voice.name || 'Unavailable',
    voiceLang: cv?.voice.lang || 'en-US',
    gender,
    desiredGender,
    genderMatched,
    isSharedFallback,
    pitch,
    rate,
    isManualOverride,
    warning,
  };
}

export function getStudentVoicePreviewText(studentId: string): string {
  const id = studentId.toLowerCase();
  if (id === 'sara') {
    return 'What happens if the input is empty or hits an edge case?';
  }
  if (id === 'ahmed') {
    return 'So the condition runs once after the loop finishes, right?';
  }
  return 'Could you walk through that with one simple everyday example?';
}

const CANONICAL_NAME_HINTS_RE = /\b(?:zahid|sara|ahmed)\b/gi;
const CS_TERM_HINTS_RE =
  /\b(?:if|elif|else|boolean|conditional|conditions|for loop|while loop|range|function|array|return|print|python|variable|iteration|indentation|syntax)\b/gi;
const VARIANT_NAME_HINTS_RE = /\b(?:zaid|zahed|zahad|zaheed|jahid|zayed|sarah|ahmad|loop|loops)\b/gi;

/**
 * Selects the best hypothesis among SpeechRecognition alternatives when maxAlternatives > 1.
 * Favors hypotheses matching canonical student names (Zahid, Sara, Ahmed) or CS terminology
 * when recognizer confidence is close, without altering teacher intent.
 */
export function selectBestSpeechAlternative(
  alternatives: Array<{ transcript?: string; confidence?: number }>
): string {
  if (!Array.isArray(alternatives) || alternatives.length === 0) return '';
  const valid = alternatives
    .map((alt, index) => ({
      transcript: String(alt?.transcript || '').trim(),
      confidence: typeof alt?.confidence === 'number' && alt.confidence > 0 ? alt.confidence : index === 0 ? 0.85 : 0.75,
      index,
    }))
    .filter((a) => a.transcript.length > 0);

  if (valid.length === 0) return '';
  if (valid.length === 1) return valid[0].transcript;

  const top = valid[0];
  let best = top;
  let bestScore = -1;

  for (const item of valid) {
    // Only consider alternatives reasonably close in acoustic confidence to the primary result
    if (top.confidence - item.confidence > 0.16 && item.index > 0) continue;
    const canonicalMatches = item.transcript.match(CANONICAL_NAME_HINTS_RE)?.length || 0;
    const csMatches = item.transcript.match(CS_TERM_HINTS_RE)?.length || 0;
    const variantMatches = item.transcript.match(VARIANT_NAME_HINTS_RE)?.length || 0;
    const score =
      item.confidence * 100 +
      canonicalMatches * 14 +
      csMatches * 12 +
      variantMatches * 5 -
      item.index * 2;
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  return best.transcript;
}

/**
 * Repairs unmistakable SpeechRecognition phonetic mishearings for Pakistani-accented English,
 * CS programming terms (if, elif, else, conditional statements, Boolean expressions, loops),
 * and classroom student names (Zahid, Sara, Ahmed) — strictly preserving the teacher's meaning
 * and never altering or fixing conceptual claims.
 */
export function normalizeEnglishSpeechTranscript(raw: string): string {
  // Enforce English-only text output (strip stray non-Latin scripts if hallucinated by a browser engine)
  let text = String(raw || '')
    .replace(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0900-\u097F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';

  // Remove isolated leading hesitation noise cleanly ("um, so a loop..." -> "so a loop...")
  text = text.replace(/^(?:u+m+|u+h+|e+r+|a+h+|h+m+)[,\s]+(?=\S)/i, '');

  // Spoken variations of student names
  text = text
    .replace(/\b(?:zahid|zahed|zahad|zaheed|jahid|zayed|sahid|zaid)\b/gi, 'Zahid')
    .replace(/\b(?:sara|sarah|saara|sahra|saraah)\b/gi, 'Sara')
    .replace(/\b(?:ahmed|ahmad|ehmed|ehmad|ahmet|amed|ahmid)\b/gi, 'Ahmed');

  // Unmistakable STT acoustic mishearings for CS programming terms (preserving conceptual truth claims)
  text = text
    .replace(/\b(?:el\s+if|e-?lif|ellif|alif)\b/gi, 'elif')
    .replace(/\b(?:a\s+leaf|e\s+leaf|elf)\s+(?=(?:statement|block|condition|branch|clause)\b)/gi, 'elif ')
    .replace(/\b(?:four|4)\s+loop(s)?\b/gi, (_m, s) => (s ? 'for loops' : 'for loop'))
    .replace(/\bforloop(s)?\b/gi, (_m, s) => (s ? 'for loops' : 'for loop'))
    .replace(/\b(?:wild|vial)\s+loop(s)?\b/gi, (_m, s) => (s ? 'while loops' : 'while loop'))
    .replace(/\bwhileloop(s)?\b/gi, (_m, s) => (s ? 'while loops' : 'while loop'))
    .replace(/\b(?:elce|ells)\b(?=\s+(?:statement|block|condition|branch|part))/gi, 'else')
    .replace(/\b(?:bullion|booleen|boolian)\b/gi, 'Boolean')
    .replace(
      /\bbullying\b(?=\s+(?:expression|expressions|value|values|logic|condition|conditions|operator|operators|variable|variables|flag|type))/gi,
      'Boolean'
    )
    .replace(/\bboolean\b/gi, 'Boolean')
    .replace(/\btrue\s+(or|and)\s+falls\b/gi, (_m, conj) => `true ${conj.toLowerCase()} false`)
    .replace(/\b(?:conductional|condition\s+al)\s+(statement|statements|logic|check|branch)\b/gi, 'conditional $1')
    .replace(/\boff\s+by\s+one\b/gi, 'off-by-one')
    .replace(/\b(?:pie\s*thon|pythan|pithon)\b/gi, 'Python')
    .replace(/\bin\s+dentation\b/gi, 'indentation')
    .replace(/\b(?:cintax|sin\s+tax)\b(?=\s+(?:error|rule|of|in))/gi, 'syntax');

  return text.replace(/\s+/g, ' ').trim();
}

const INCOMPLETE_END_RE =
  /(?:,|\.\.\.|—|-|\b(?:and|or|but|because|since|so|that|which|who|where|when|while|whether|unless|until|if|elif|else|then|than|with|for|from|into|about|like|the|a|an|is|are|was|were|to|of|in|on|at|by|as|equals|means|um|uh|er)|(?:such as|for example|for instance|let's say|in other words))\s*$/i;

/**
 * Adaptive pause window centered around ~1 second of silence so finalized
 * English explanations appear promptly in transcript without cutting off fragmented
 * or incomplete clauses.
 */
export function computeAdaptivePauseDelayMs(text: string): number {
  const clean = String(text || '').trim();
  if (!clean) return 1000;
  const wordCount = clean.split(/\s+/).filter(Boolean).length;
  if (INCOMPLETE_END_RE.test(clean)) return 1850;
  if (/[.?!]\s*$/.test(clean) && wordCount >= 2) return 950;
  if (wordCount <= 2) return 1450;
  return 1000;
}

export function endsWithIncompletePhrase(text: string): boolean {
  return INCOMPLETE_END_RE.test(String(text || '').trim());
}

/**
 * Normalizes utterances for short-window deduplication so continuous SpeechRecognition
 * re-emissions do not send duplicate teacher messages or duplicate API requests.
 */
export function normalizeTranscriptForDedup(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const PURE_FILLER_RE =
  /^(?:u+m+|u+h+|e+r+|a+h+|h+m+|mm+|oh+|eh+|hmm+|umm+|uhh+|uh[- ]?huh|mm[- ]?hmm|okay|ok|alright|so|well|right|now|let's see)[\s.!?,]*$/i;

export function isLowValueFiller(text: string): boolean {
  const clean = String(text || '').trim();
  if (!clean) return true;
  if (clean.length < 2) return true;
  return PURE_FILLER_RE.test(clean);
}

const INTERRUPT_CUE_RE =
  /\b(?:stop|wait|hold on|excuse me|listen|one second|one minute|pause|quiet)\b/i;

export function isInterruptCue(text: string): boolean {
  return INTERRUPT_CUE_RE.test(String(text || ''));
}

export interface StudentTargetingResult {
  targetedIds: string[];
  uncertainName: boolean;
}

const STRICT_CANONICAL_NAME_RE: Array<{ id: string; strict: RegExp; weak: RegExp }> = [
  {
    id: 'zahid',
    strict: /\b(?:zahid|zahed|zahad|zaheed)\b/i,
    weak: /\b(?:zaid|jahid|zayed|sahid)\b/i,
  },
  {
    id: 'sara',
    strict: /\b(?:sara|sarah)\b/i,
    weak: /\b(?:saara|sahra|saraah)\b/i,
  },
  {
    id: 'ahmed',
    strict: /\b(?:ahmed|ahmad)\b/i,
    weak: /\b(?:ehmed|ehmad|ahmet|amed|ahmid)\b/i,
  },
];

/**
 * Extracts student IDs in order mentioned while avoiding uncertain guesses when text
 * comes from a noisy fallback or weak phonetic approximation.
 */
export function detectConfidentStudentTargets(
  text: string,
  activeIds: string[] = ['zahid', 'sara', 'ahmed'],
  options?: { allowWeakVariants?: boolean }
): StudentTargetingResult {
  const input = String(text || '').trim();
  if (!input) return { targetedIds: [], uncertainName: false };
  const allowWeak = options?.allowWeakVariants !== false;
  const allowed = new Set(activeIds.map((id) => id.toLowerCase()));
  const hits: Array<{ id: string; idx: number }> = [];
  let uncertainName = false;

  for (const entry of STRICT_CANONICAL_NAME_RE) {
    if (!allowed.has(entry.id)) continue;
    const strictMatch = entry.strict.exec(input);
    if (strictMatch) {
      hits.push({ id: entry.id, idx: strictMatch.index });
      continue;
    }
    const weakMatch = entry.weak.exec(input);
    if (weakMatch) {
      if (allowWeak) {
        hits.push({ id: entry.id, idx: weakMatch.index });
      } else {
        uncertainName = true;
      }
    }
  }

  hits.sort((a, b) => a.idx - b.idx);
  return { targetedIds: hits.map((h) => h.id), uncertainName };
}

export interface TriggerDecision {
  shouldRespond: boolean;
  reason: 'direct_address' | 'question' | 'invitation' | 'possible_misconception' | 'none';
  addressedStudentIds: string[];
  uncertainName: boolean;
}

const QUESTION_START_OR_PHRASE_RE =
  /(?:\?\s*$|\b(?:can|could|would|will|do|does|did|is|are|was|were|have|has)\s+(?:you|anyone|anybody|someone|somebody|we|this|it|that)\b|\b(?:what|why|how|which|who|when|where)\s+(?:is|are|do|does|did|will|would|happens|if)\b|\b(?:right|correct|clear so far|make sense|understood|follow along)\s*\??\s*$)/i;

const INVITATION_RE =
  /\b(?:any questions|anyone|anybody|who wants|who can|what do you think|tell me|your turn|go ahead|try answering|raise your hand|explain back|what would happen)\b/i;

const MISCONCEPTION_CUE_RE =
  /(?:\bsingle equals?\b.{0,24}\b(?:compare|checks?|equality|same)\b|\brange\s*\(\s*1\s*,\s*5\s*\)\s*(?:includes?|reaches?|gives?)\s*5\b|\belif\b.{0,24}\balways runs?\b|\bfor loop\b.{0,20}\binfinite\b|\bboolean\b.{0,20}\b(?:three|3|many|number)\b|\b=\s*(?:is|means)\s*(?:equal to|equality|comparison)\b)/i;

const DIRECT_VOCATIVE_OR_IMPERATIVE_NAME_RE =
  /(?:^\s*(?:okay|ok|alright|so|now|hey|hi|well|then)?[\s,]*(?:zahid|sara|ahmed)\b(?:\s+and\s+(?:zahid|sara|ahmed))*\s*[,?!]|\b(?:zahid|sara|ahmed)\b[,]?\s+(?:please\s+)?(?:explain|answer|trace|tell|read|solve|try|check|what|how|why|can|could|would|do|did|will|are|is)\b|\b(?:what|how)\s+about\s+(?:you[\s,]+)?(?:zahid|sara|ahmed)\b)/i;

/**
 * Decouples transcription finalization from automatic AI replies.
 * After ~1s silence, finalized teacher speech ALWAYS appears in transcript immediately,
 * while AI students only auto-respond on complete questions, direct invitations,
 * direct student addressing, or completed conceptual mistakes — never on unfinished
 * thoughts or normal mid-lecture statements.
 */
export function evaluateTeacherTriggerDecision(
  latestText: string,
  activeStudentIds: string[] = ['zahid', 'sara', 'ahmed'],
  options?: { isUncertainTranscript?: boolean }
): TriggerDecision {
  const clean = String(latestText || '').trim();
  const isUncertain = Boolean(options?.isUncertainTranscript);

  if (!clean || isLowValueFiller(clean) || endsWithIncompletePhrase(clean)) {
    return {
      shouldRespond: false,
      reason: 'none',
      addressedStudentIds: [],
      uncertainName: false,
    };
  }

  const targeting = detectConfidentStudentTargets(clean, activeStudentIds, {
    allowWeakVariants: !isUncertain,
  });
  const wordCount = clean.split(/\s+/).filter(Boolean).length;
  const hasQuestion = wordCount >= 3 && QUESTION_START_OR_PHRASE_RE.test(clean);
  const hasInvitation = INVITATION_RE.test(clean);

  // 1. Direct addressing of specific student(s) (vocative, question, or invitation —
  // not passing mentions like "an example for Zahid, Sara, and Ahmed.")
  if (targeting.targetedIds.length > 0) {
    const looksLikeThirdPersonAttribution =
      /\b(?:as|like)\s+(?:zahid|sara|ahmed)\s+(?:said|mentioned|asked)\b/i.test(clean) &&
      !hasQuestion &&
      !hasInvitation;

    const isDirectCall =
      wordCount <= 4 ||
      hasQuestion ||
      hasInvitation ||
      DIRECT_VOCATIVE_OR_IMPERATIVE_NAME_RE.test(clean);

    if (!looksLikeThirdPersonAttribution && isDirectCall) {
      return {
        shouldRespond: true,
        reason: 'direct_address',
        addressedStudentIds: targeting.targetedIds,
        uncertainName: targeting.uncertainName,
      };
    }
  }

  // 2. Question asked to class
  if (hasQuestion) {
    return {
      shouldRespond: true,
      reason: 'question',
      addressedStudentIds: [],
      uncertainName: targeting.uncertainName,
    };
  }

  // 3. Explicit participation invitation
  if (hasInvitation) {
    return {
      shouldRespond: true,
      reason: 'invitation',
      addressedStudentIds: [],
      uncertainName: targeting.uncertainName,
    };
  }

  // 4. Clear misconception stated at end of a complete thought
  if (wordCount >= 5 && MISCONCEPTION_CUE_RE.test(clean)) {
    return {
      shouldRespond: true,
      reason: 'possible_misconception',
      addressedStudentIds: [],
      uncertainName: targeting.uncertainName,
    };
  }

  return {
    shouldRespond: false,
    reason: 'none',
    addressedStudentIds: [],
    uncertainName: targeting.uncertainName,
  };
}

/**
 * Detects whether captured microphone text is likely speaker echo bleed from
 * the currently playing AI student utterance rather than intentional teacher speech.
 */
export function isLikelyEchoOfAiSpeech(capturedText: string, aiSpokenText: string): boolean {
  const capNorm = normalizeTranscriptForDedup(capturedText);
  const aiNorm = normalizeTranscriptForDedup(aiSpokenText);
  if (!capNorm || !aiNorm) return false;
  if (capNorm === aiNorm || (capNorm.length >= 4 && aiNorm.includes(capNorm))) return true;

  const capWords = capNorm.split(' ').filter((w) => w.length >= 2);
  if (capWords.length === 0) return false;
  const aiSet = new Set(aiNorm.split(' ').filter((w) => w.length >= 2));
  let matched = 0;
  for (const w of capWords) {
    if (aiSet.has(w)) matched += 1;
  }
  const ratio = matched / capWords.length;
  return capWords.length === 1 ? matched === 1 : ratio >= 0.6;
}

export function speakPreviewWithVoice(
  studentId: string,
  preferences?: StudentVoicePreferences,
  onDone?: () => void
): StudentVoiceAssignment | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = getBrowserVoices();
  const assignments = resolveAllStudentVoices(voices, 'English', preferences);
  const assigned = assignments[studentId.toLowerCase()];
  if (!assigned || !assigned.voice) {
    onDone?.();
    return assigned || null;
  }

  const speakText = getStudentVoicePreviewText(studentId);
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(speakText);
    utter.lang = assigned.voice.lang || 'en-US';
    utter.voice = assigned.voice;
    utter.pitch = assigned.pitch;
    utter.rate = assigned.rate;
    utter.onend = () => onDone?.();
    utter.onerror = () => onDone?.();
    window.speechSynthesis.speak(utter);
  } catch {
    onDone?.();
  }
  return assigned;
}

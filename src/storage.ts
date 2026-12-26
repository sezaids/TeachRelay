import {
  AppSettings,
  ASSETS,
  TeachingSessionRecord,
  TopicQualificationState,
} from './types';

const KEYS = {
  SESSIONS: 'teachrelay_sessions_v1',
  SETTINGS: 'teachrelay_settings_v1',
  QUALIFICATIONS: 'teachrelay_qualifications_v1',
  THEME: 'teachrelay_theme',
};

export const DEFAULT_SETTINGS: AppSettings = {
  teacherName: 'Guest Educator',
  theme: 'light',
  defaultLanguage: 'English',
  defaultDuration: 10,
  consentWorkspaceContext: true,
  consentCameraFraming: false,
  voicePreferences: {
    english: {},
  },
};

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(KEYS.SETTINGS);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw);
    const rawEngPrefs: Record<string, string> = {
      ...(parsed?.voicePreferences?.english || {}),
    };
    if (rawEngPrefs.ali && !rawEngPrefs.zahid) {
      rawEngPrefs.zahid = rawEngPrefs.ali;
    }
    delete rawEngPrefs.ali;

    const merged: AppSettings = {
      ...DEFAULT_SETTINGS,
      ...parsed,
      defaultLanguage: 'English',
      voicePreferences: {
        english: rawEngPrefs,
      },
    };
    return merged;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(
      KEYS.SETTINGS,
      JSON.stringify({ ...settings, defaultLanguage: 'English' })
    );
    localStorage.setItem(KEYS.THEME, settings.theme);
  } catch {}
}

export function loadSessions(): TeachingSessionRecord[] {
  try {
    const raw = localStorage.getItem(KEYS.SESSIONS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((s: any) => {
      if (!s || typeof s !== 'object') return s;
      const nextConfig =
        s.config && s.config.language !== 'English'
          ? { ...s.config, language: 'English' }
          : s.config;
      const nextStates = Array.isArray(s.studentFinalStates)
        ? s.studentFinalStates.map((st: any) =>
            st?.id === 'ali' || st?.name === 'Ali'
              ? { ...st, id: 'zahid', name: 'Zahid' }
              : st
          )
        : s.studentFinalStates;
      const nextTranscript = Array.isArray(s.transcript)
        ? s.transcript.map((m: any) =>
            m?.speakerId === 'ali' || m?.speakerName === 'Ali'
              ? {
                  ...m,
                  speakerId: m.speakerId === 'ali' ? 'zahid' : m.speakerId,
                  speakerName: m.speakerName === 'Ali' ? 'Zahid' : m.speakerName,
                }
              : m
          )
        : s.transcript;
      const nextReport = s.report
        ? {
            ...s.report,
            studentUnderstanding: Array.isArray(s.report.studentUnderstanding)
              ? s.report.studentUnderstanding.map((u: any) =>
                  u?.name === 'Ali' ? { ...u, name: 'Zahid' } : u
                )
              : s.report.studentUnderstanding,
          }
        : s.report;
      return {
        ...s,
        config: nextConfig,
        studentFinalStates: nextStates,
        transcript: nextTranscript,
        report: nextReport,
      };
    });
  } catch {
    return [];
  }
}

export function saveSessions(sessions: TeachingSessionRecord[]): void {
  try {
    localStorage.setItem(KEYS.SESSIONS, JSON.stringify(sessions));
  } catch {}
}

export function loadQualifications(): Record<string, TopicQualificationState> {
  try {
    const raw = localStorage.getItem(KEYS.QUALIFICATIONS);
    if (!raw) return {};
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

export function saveQualifications(q: Record<string, TopicQualificationState>): void {
  try {
    localStorage.setItem(KEYS.QUALIFICATIONS, JSON.stringify(q));
  } catch {}
}

/**
 * Generates clearly labeled DEMO sessions for judges to explore charts and reports immediately.
 * Demonstration records have `isDemo: true` and are strictly EXCLUDED from Peer Teacher Qualification counts.
 */
export function buildDemoSessions(): TeachingSessionRecord[] {
  const now = Date.now();
  const day = 86400 * 1000;

  return [
    {
      id: 'demo_loops_1',
      createdAt: new Date(now - 6 * day).toISOString(),
      isDemo: true,
      config: {
        subject: 'Computer Science',
        topic: 'Loops',
        difficulty: 'Beginner',
        durationMinutes: 10,
        studentCount: 3,
        language: 'English',
        cameraEnabled: false,
        micEnabled: false,
      },
      durationSeconds: 485,
      studentFinalStates: [
        { id: 'zahid', name: 'Zahid', understanding: 78, reaction: 'understood' },
        { id: 'sara', name: 'Sara', understanding: 86, reaction: 'aha' },
        { id: 'ahmed', name: 'Ahmed', understanding: 72, reaction: 'understood' },
      ],
      transcript: [
        {
          id: 'dt1',
          speakerId: 'teacher',
          speakerName: 'Demo Teacher',
          speakerRole: 'teacher',
          text: 'Think of a for-loop like handing out notebooks to every student in a row—you repeat the exact same action until you reach the last desk.',
          timestampMs: now - 6 * day,
          elapsedSeconds: 42,
          timestampLabel: '00:42',
        },
        {
          id: 'dt2',
          speakerId: 'zahid',
          speakerName: 'Zahid',
          speakerRole: 'student',
          text: 'That notebook example makes sense! So range(1, 5) hands out 5 notebooks?',
          timestampMs: now - 6 * day + 15000,
          elapsedSeconds: 57,
          timestampLabel: '00:57',
          reaction: 'curious',
          avatarUrl: ASSETS.avatarAli,
        },
        {
          id: 'dt3',
          speakerId: 'teacher',
          speakerName: 'Demo Teacher',
          speakerRole: 'teacher',
          text: 'Great catch Zahid—actually range(1, 5) stops before 5, so it gives 1, 2, 3, and 4 (four items total). To include 5, we write range(1, 6).',
          timestampMs: now - 6 * day + 35000,
          elapsedSeconds: 77,
          timestampLabel: '01:17',
        },
      ],
      report: {
        insufficientEvidence: false,
        overallScore: 81,
        qualifiesForRubric: true,
        rubric: {
          communication: { score: 84, weight: 25, rationale: 'Warm, structured pacing with direct acknowledgment of Zahid by name.' },
          conceptAccuracy: { score: 85, weight: 35, rationale: 'Accurately clarified Python range() upper-bound exclusivity.' },
          explanationClarity: { score: 80, weight: 20, rationale: 'Effective classroom notebook analogy made repetition concrete.' },
          engagement: { score: 72, weight: 20, rationale: 'Good response to Zahid, though Sara and Ahmed could be prompted more actively.' },
        },
        mistakesAndCorrections: [],
        transcriptEvidence: [
          {
            timestamp: '00:42',
            speaker: 'Demo Teacher',
            quote: 'Think of a for-loop like handing out notebooks to every student in a row',
            impact: 'Anchored abstract iteration in an everyday analogy.',
          },
          {
            timestamp: '01:17',
            speaker: 'Demo Teacher',
            quote: 'actually range(1, 5) stops before 5, so it gives 1, 2, 3, and 4',
            impact: 'Prevented a classic off-by-one misconception immediately.',
          },
        ],
        keyTimestamps: [
          { time: '00:42', event: 'Introduced loop analogy' },
          { time: '00:57', event: 'Zahid asked about range upper bound' },
          { time: '01:17', event: 'Clarified exclusive stop index' },
        ],
        strengths: ['Clear real-world analogy', 'Immediate correction of off-by-one boundary confusion'],
        weaknesses: ['Could invite Ahmed to trace an iteration manually'],
        studentUnderstanding: [
          { name: 'Zahid', level: 78, takeaway: 'Grasped repetition and exclusive upper bounds.' },
          { name: 'Sara', level: 86, takeaway: 'Ready to compare for-loops with while-loops.' },
          { name: 'Ahmed', level: 72, takeaway: 'Needs one trace example with break/continue.' },
        ],
        recommendations: ['Ask Ahmed to predict the final output before running code.', 'Compare when to choose while vs for loops.'],
        nextSessionGoals: ['Trace a loop iteration variable table live', 'Include one break/continue edge case'],
      },
    },
    {
      id: 'demo_functions_2',
      createdAt: new Date(now - 3 * day).toISOString(),
      isDemo: true,
      config: {
        subject: 'Computer Science',
        topic: 'Functions',
        difficulty: 'Intermediate',
        durationMinutes: 10,
        studentCount: 3,
        language: 'English',
        cameraEnabled: false,
        micEnabled: false,
      },
      durationSeconds: 510,
      studentFinalStates: [
        { id: 'zahid', name: 'Zahid', understanding: 68, reaction: 'curious' },
        { id: 'sara', name: 'Sara', understanding: 82, reaction: 'understood' },
        { id: 'ahmed', name: 'Ahmed', understanding: 60, reaction: 'mistake' },
      ],
      transcript: [
        {
          id: 'df1',
          speakerId: 'teacher',
          speakerName: 'Demo Teacher',
          speakerRole: 'teacher',
          text: 'Functions let us wrap reusable steps under a clear name. print() shows text on screen, while return hands a value back so the rest of your code can calculate with it.',
          timestampMs: now - 3 * day,
          elapsedSeconds: 55,
          timestampLabel: '00:55',
        },
        {
          id: 'df2',
          speakerId: 'ahmed',
          speakerName: 'Ahmed',
          speakerRole: 'student',
          text: 'Wait, so if I print the result inside the function, I can still multiply it by 2 outside?',
          timestampMs: now - 3 * day + 25000,
          elapsedSeconds: 80,
          timestampLabel: '01:20',
          reaction: 'mistake',
          avatarUrl: ASSETS.avatarAhmed,
        },
      ],
      report: {
        insufficientEvidence: false,
        overallScore: 74,
        qualifiesForRubric: false,
        rubric: {
          communication: { score: 78, weight: 25, rationale: 'Clear opening definition with concise phrasing.' },
          conceptAccuracy: { score: 72, weight: 35, rationale: 'Accurate distinction between print and return, though None return behavior remained unaddressed.' },
          explanationClarity: { score: 76, weight: 20, rationale: 'Good verbal contrast; adding a code execution trace would strengthen clarity.' },
          engagement: { score: 70, weight: 20, rationale: 'Prompted Ahmed to test his mental model.' },
        },
        mistakesAndCorrections: [
          {
            timestamp: '01:20',
            mistake: 'Ahmed assumed a printed value can be reused outside the function for multiplication.',
            correction: 'Explain that a Python function without return implicitly returns None, causing a TypeError if multiplied.',
          },
        ],
        transcriptEvidence: [
          {
            timestamp: '00:55',
            speaker: 'Demo Teacher',
            quote: 'return hands a value back so the rest of your code can calculate with it',
            impact: 'Correct conceptual distinction between side effects and return values.',
          },
        ],
        keyTimestamps: [
          { time: '00:55', event: 'Explained print vs return' },
          { time: '01:20', event: 'Ahmed raised common None-return misconception' },
        ],
        strengths: ['Concise mental model for reusable functions'],
        weaknesses: ['Left Ahmed’s misconception about None return value unresolved'],
        studentUnderstanding: [
          { name: 'Zahid', level: 68, takeaway: 'Understands why we name functions.' },
          { name: 'Sara', level: 82, takeaway: 'Wants to explore local vs global scope.' },
          { name: 'Ahmed', level: 60, takeaway: 'Needs live demo showing TypeError with None.' },
        ],
        recommendations: ['Run the Python sandbox to demonstrate printing vs returning None.', 'Check for understanding immediately after correcting Ahmed.'],
        nextSessionGoals: ['Address implicit None returns explicitly', 'Add a quick return-value prediction check'],
      },
    },
    {
      id: 'demo_arrays_3',
      createdAt: new Date(now - 1 * day).toISOString(),
      isDemo: true,
      config: {
        subject: 'Computer Science',
        topic: 'Arrays',
        difficulty: 'Intermediate',
        durationMinutes: 15,
        studentCount: 3,
        language: 'English',
        cameraEnabled: false,
        micEnabled: false,
      },
      durationSeconds: 615,
      studentFinalStates: [
        { id: 'zahid', name: 'Zahid', understanding: 84, reaction: 'understood' },
        { id: 'sara', name: 'Sara', understanding: 90, reaction: 'aha' },
        { id: 'ahmed', name: 'Ahmed', understanding: 81, reaction: 'understood' },
      ],
      transcript: [
        {
          id: 'da1',
          speakerId: 'teacher',
          speakerName: 'Demo Teacher',
          speakerRole: 'teacher',
          text: 'Zero-based indexing measures the offset from the start of the list. The first item sits at offset 0, so a 4-item list ends at index 3.',
          timestampMs: now - 1 * day,
          elapsedSeconds: 30,
          timestampLabel: '00:30',
        },
      ],
      report: {
        insufficientEvidence: false,
        overallScore: 87,
        qualifiesForRubric: true,
        rubric: {
          communication: { score: 88, weight: 25, rationale: 'Confident, encouraging explanation tempo.' },
          conceptAccuracy: { score: 90, weight: 35, rationale: 'Explained zero-based indexing accurately as memory offset.' },
          explanationClarity: { score: 85, weight: 20, rationale: 'Clean example linking length 4 to max index 3.' },
          engagement: { score: 82, weight: 20, rationale: 'Strong comprehension checks across the group.' },
        },
        mistakesAndCorrections: [],
        transcriptEvidence: [
          {
            timestamp: '00:30',
            speaker: 'Demo Teacher',
            quote: 'Zero-based indexing measures the offset from the start of the list',
            impact: 'Gave students a durable first-principles intuition.',
          },
        ],
        keyTimestamps: [{ time: '00:30', event: 'Explained offset intuition for zero-based indexing' }],
        strengths: ['First-principles explanation of indexing', 'Consistent technical precision'],
        weaknesses: ['Could introduce negative indexing or slicing next'],
        studentUnderstanding: [
          { name: 'Zahid', level: 84, takeaway: 'Clear on why first index is 0.' },
          { name: 'Sara', level: 90, takeaway: 'Connected indexing to memory addresses.' },
          { name: 'Ahmed', level: 81, takeaway: 'Avoided IndexError on traversal.' },
        ],
        recommendations: ['Practice teaching list mutation vs copying in the next session.'],
        nextSessionGoals: ['Draw memory slots on the whiteboard', 'Contrast shallow copy vs aliasing'],
      },
    },
  ];
}

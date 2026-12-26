export type NavTab =
  | 'dashboard'
  | 'practice'
  | 'progress'
  | 'reports'
  | 'classroom'
  | 'settings';

export type Difficulty = 'Beginner' | 'Intermediate' | 'Advanced';
export type SessionLanguage = 'English';

export type StudentReaction =
  | 'listening'
  | 'confused'
  | 'curious'
  | 'understood'
  | 'mistake'
  | 'volunteering'
  | 'aha';

export interface AIStudentProfile {
  id: string;
  name: string;
  role: string;
  personality: string;
  avatarUrl: string;
  accentColor: string;
  voiceName: string;
  voiceLabel: string;
  understanding: number;
  reaction: StudentReaction;
  handRaised: boolean;
  handRaiseReason?: string;
  pendingQuestion?: string;
  lastMessage?: string;
}

export interface TranscriptMessage {
  id: string;
  speakerId: string;
  speakerName: string;
  speakerRole: 'teacher' | 'student' | 'system';
  text: string;
  timestampMs: number;
  elapsedSeconds: number;
  timestampLabel: string;
  reaction?: StudentReaction;
  handRaised?: boolean;
  avatarUrl?: string;
  inputSource?: 'text' | 'mic';
  utteranceId?: string;
  transcriptionEngine?: 'cloud-speech-v2' | 'gemini-transcribe' | 'browser-stt' | 'text';
  uncertain?: boolean;
  edited?: boolean;
}

export interface RubricMetric {
  score: number | null;
  weight: number;
  rationale: string;
}

export interface CameraObservation {
  framing: string;
  lighting: string;
  visibility: string;
  suggestions: string[];
}

export interface EvaluationReport {
  insufficientEvidence: boolean;
  insufficientReason?: string;
  overallScore: number | null;
  rubric: {
    communication: RubricMetric;
    conceptAccuracy: RubricMetric;
    explanationClarity: RubricMetric;
    engagement: RubricMetric;
  };
  mistakesAndCorrections: Array<{
    timestamp: string;
    mistake: string;
    correction: string;
  }>;
  transcriptEvidence: Array<{
    timestamp: string;
    speaker: string;
    quote: string;
    impact: string;
  }>;
  keyTimestamps: Array<{
    time: string;
    event: string;
  }>;
  strengths: string[];
  weaknesses: string[];
  studentUnderstanding: Array<{
    name: string;
    level: number;
    takeaway: string;
  }>;
  recommendations: string[];
  nextSessionGoals: string[];
  cameraSummary?: string;
  cameraObservation?: CameraObservation | null;
  qualifiesForRubric: boolean;
}

export interface SessionConfig {
  subject: string;
  topic: string;
  difficulty: Difficulty;
  durationMinutes: 5 | 10 | 15 | 20;
  studentCount: 1 | 2 | 3;
  language: SessionLanguage;
  cameraEnabled: boolean;
  micEnabled: boolean;
}

export interface TeachingSessionRecord {
  id: string;
  createdAt: string;
  isDemo: boolean;
  config: SessionConfig;
  durationSeconds: number;
  transcript: TranscriptMessage[];
  studentFinalStates: Array<{
    id: string;
    name: string;
    understanding: number;
    reaction: StudentReaction;
  }>;
  codeSnapshot?: string;
  codeOutput?: string;
  report: EvaluationReport;
}

export interface TopicQualificationState {
  topic: string;
  assessmentPassed: boolean;
  assessmentPassedAt?: string;
  assessmentScore?: number;
  badgeUnlocked: boolean;
}

export interface AssessmentQuestion {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
}

export interface StudentVoicePrefs {
  english: Record<string, string>;
}

export interface AppSettings {
  teacherName: string;
  theme: 'light' | 'dark';
  defaultLanguage: SessionLanguage;
  defaultDuration: 5 | 10 | 15 | 20;
  consentWorkspaceContext: boolean;
  consentCameraFraming: boolean;
  voicePreferences?: StudentVoicePrefs;
}

export const ASSETS = {
  avatarAli: '/src/assets/images/avatar_ali_1798292078724.jpg',
  avatarSara: '/src/assets/images/avatar_sara_1798292078483.jpg',
  avatarAhmed: '/src/assets/images/avatar_ahmed_1798292079420.jpg',
  heroWorkspace: '/src/assets/images/hero_teaching_workspace_1798292078480.jpg',
  badgePeerTeacher: '/src/assets/images/badge_peer_teacher_1798292079419.jpg',
};

export const PREDEFINED_TOPICS = [
  {
    subject: 'Computer Science',
    topic: 'Loops',
    description: 'For/while iteration, loop control (break/continue), and off-by-one reasoning.',
    starterCode: `# Teaching Example: Sum even numbers from 1 to 10\ntotal = 0\nfor n in range(1, 11):\n    if n % 2 == 0:\n        total += n\n        print(f"Adding {n}, total = {total}")\n\nprint("Final total:", total)\n`,
  },
  {
    subject: 'Computer Science',
    topic: 'Conditional Statements',
    description: 'if / elif / else branching, boolean logic, and edge-case ordering.',
    starterCode: `# Teaching Example: Grade classifier\ndef classify_grade(score):\n    if score >= 90:\n        return "A"\n    elif score >= 80:\n        return "B"\n    elif score >= 70:\n        return "C"\n    else:\n        return "Needs Review"\n\nfor s in [95, 82, 70, 58]:\n    print(s, "->", classify_grade(s))\n`,
  },
  {
    subject: 'Computer Science',
    topic: 'Functions',
    description: 'Parameters, return values vs print, scope, and modular decomposition.',
    starterCode: `# Teaching Example: Return vs Print\ndef calculate_area(width, height):\n    return width * height\n\nroom = calculate_area(5, 4)\ndouble_room = room * 2\nprint("Room area:", room)\nprint("Double area:", double_room)\n`,
  },
  {
    subject: 'Computer Science',
    topic: 'Arrays',
    description: 'Indexing, slicing, list traversal, mutation, and common boundary errors.',
    starterCode: `# Teaching Example: Finding max value safely\nscores = [72, 88, 65, 94, 81]\nhighest = scores[0]\nfor s in scores:\n    if s > highest:\n        highest = s\n\nprint("Scores:", scores)\nprint("Highest score:", highest)\n`,
  },
  {
    subject: 'Computer Science',
    topic: 'Object-Oriented Programming',
    description: 'Classes, objects, attributes, methods, encapsulation, and inheritance.',
    starterCode: `# Teaching Example: Class & Instance\nclass Student:\n    def __init__(self, name, topic):\n        self.name = name\n        self.topic = topic\n        self.points = 0\n\n    def complete_lesson(self):\n        self.points += 10\n        print(f"{self.name} earned 10 pts in {self.topic}")\n\nzahid = Student("Zahid", "OOP")\nzahid.complete_lesson()\nprint("Total points:", zahid.points)\n`,
  },
  {
    subject: 'Computer Science',
    topic: 'Data Structures',
    description: 'Stacks, queues, hash maps/dictionaries, and choosing the right structure.',
    starterCode: `# Teaching Example: Frequency counter with a dictionary\nwords = ["loop", "if", "loop", "func", "loop", "if"]\ncounts = {}\nfor w in words:\n    counts[w] = counts.get(w, 0) + 1\n\nprint("Word frequencies:", counts)\n`,
  },
];

export const DEFAULT_STUDENTS: AIStudentProfile[] = [
  {
    id: 'zahid',
    name: 'Zahid',
    role: 'Beginner learner',
    personality: 'Needs simple everyday analogies, small concrete examples, and clear definitions without unexplained jargon.',
    avatarUrl: ASSETS.avatarAli,
    accentColor: 'teal',
    voiceName: 'Puck',
    voiceLabel: 'Young, friendly male voice',
    understanding: 28,
    reaction: 'listening',
    handRaised: false,
  },
  {
    id: 'sara',
    name: 'Sara',
    role: 'Curious questioner',
    personality: 'Quickly grasps basics and asks intelligent edge-case, why, and what-if follow-up questions.',
    avatarUrl: ASSETS.avatarSara,
    accentColor: 'indigo',
    voiceName: 'Kore',
    voiceLabel: 'Natural, friendly female voice',
    understanding: 45,
    reaction: 'curious',
    handRaised: false,
  },
  {
    id: 'ahmed',
    name: 'Ahmed',
    role: 'Engaged peer',
    personality: 'Participates actively, tries to summarize ideas in his own words, and occasionally makes realistic conceptual mistakes so the teacher can practice correcting him.',
    avatarUrl: ASSETS.avatarAhmed,
    accentColor: 'blue',
    voiceName: 'Charon',
    voiceLabel: 'Mature, deeper male voice',
    understanding: 38,
    reaction: 'listening',
    handRaised: false,
  },
];

export function formatTimeMMSS(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

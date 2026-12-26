import React, { useState } from 'react';
import { Camera, Mic, Play, Users } from 'lucide-react';
import {
  DEFAULT_STUDENTS,
  Difficulty,
  PREDEFINED_TOPICS,
  SessionConfig,
} from '../types';
import { MIC_STT_ENABLED } from '../voiceEngine';

interface PracticeSetupViewProps {
  defaultDuration: 5 | 10 | 15 | 20;
  initialSubject?: string;
  initialTopic?: string;
  onStartSession: (config: SessionConfig) => void;
}

export const PracticeSetupView: React.FC<PracticeSetupViewProps> = ({
  defaultDuration,
  initialSubject = 'Computer Science',
  initialTopic = 'Loops',
  onStartSession,
}) => {
  const [useCustom, setUseCustom] = useState(
    !PREDEFINED_TOPICS.some((t) => t.topic === initialTopic)
  );
  const [selectedTopic, setSelectedTopic] = useState(initialTopic);
  const [customSubject, setCustomSubject] = useState(initialSubject);
  const [customTopic, setCustomTopic] = useState('');
  const [difficulty, setDifficulty] = useState<Difficulty>('Beginner');
  const [durationMinutes, setDurationMinutes] = useState<5 | 10 | 15 | 20>(defaultDuration);
  const [studentCount, setStudentCount] = useState<1 | 2 | 3>(3);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [micEnabled, setMicEnabled] = useState(false);

  const selectedPredefined = PREDEFINED_TOPICS.find((t) => t.topic === selectedTopic);
  const activeStudents = DEFAULT_STUDENTS.slice(0, studentCount);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const subject = useCustom ? customSubject.trim() || 'General' : selectedPredefined?.subject || 'Computer Science';
    const topic = useCustom ? customTopic.trim() || 'Core Concept' : selectedTopic;
    onStartSession({
      subject,
      topic,
      difficulty,
      durationMinutes,
      studentCount,
      language: 'English',
      cameraEnabled,
      micEnabled: MIC_STT_ENABLED ? micEnabled : false,
    });
  };

  return (
    <div className="max-w-[1100px] mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8">
      <div className="mb-6">
        <h2 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
          Configure AI Practice Session
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          Choose your topic, difficulty, and virtual learners. You can teach continuously with your microphone, text, whiteboard, Python code, or slides.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="grid lg:grid-cols-12 gap-6 items-start">
        {/* Left: Core Configuration */}
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Subject & Topic
              </label>
              <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setUseCustom(false)}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    !useCustom
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Programming Topics
                </button>
                <button
                  type="button"
                  onClick={() => setUseCustom(true)}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    useCustom
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Custom Topic
                </button>
              </div>
            </div>

            {!useCustom ? (
              <div className="grid sm:grid-cols-2 gap-2.5">
                {PREDEFINED_TOPICS.map((t) => {
                  const active = selectedTopic === t.topic;
                  return (
                    <button
                      key={t.topic}
                      type="button"
                      onClick={() => setSelectedTopic(t.topic)}
                      className={`text-left p-3.5 rounded-lg border transition-colors ${
                        active
                          ? 'border-indigo-600 dark:border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
                          : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {t.topic}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">
                        {t.description}
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                    Subject
                  </label>
                  <input
                    type="text"
                    required
                    value={customSubject}
                    onChange={(e) => setCustomSubject(e.target.value)}
                    placeholder="e.g., Physics, Biology, Calculus"
                    className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                    Topic
                  </label>
                  <input
                    type="text"
                    required
                    value={customTopic}
                    onChange={(e) => setCustomTopic(e.target.value)}
                    placeholder="e.g., Newton's Third Law"
                    className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>
            )}
          </div>

          <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
              Difficulty Level
            </label>
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
              {(['Beginner', 'Intermediate', 'Advanced'] as Difficulty[]).map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => setDifficulty(level)}
                  className={`py-2 px-2 rounded-md text-xs font-medium transition-colors ${
                    difficulty === level
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {level}
                </button>
              ))}
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                Session Duration
              </label>
              <div className="grid grid-cols-4 gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                {([5, 10, 15, 20] as const).map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    onClick={() => setDurationMinutes(mins)}
                    className={`py-2 rounded-md text-xs font-mono tabular-nums font-medium transition-colors ${
                      durationMinutes === mins
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {mins}m
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                Number of AI Students
              </label>
              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                {([1, 2, 3] as const).map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    onClick={() => setStudentCount(cnt)}
                    className={`py-2 rounded-md text-xs font-medium transition-colors inline-flex items-center justify-center gap-1 ${
                      studentCount === cnt
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <Users className="w-3.5 h-3.5" />
                    {cnt}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-3">
            <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Media Preferences (browser asks permission inside classroom)
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled={!MIC_STT_ENABLED}
                onClick={() => MIC_STT_ENABLED && setMicEnabled((v) => !v)}
                title="Start in Microphone Mode (speech-to-text input, text AI student replies)"
                className={`flex items-center justify-between px-4 py-3 rounded-lg border text-sm transition-colors ${
                  !MIC_STT_ENABLED
                    ? 'border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 bg-slate-50 dark:bg-slate-900/50 cursor-not-allowed'
                    : micEnabled
                    ? 'border-teal-600 bg-teal-50/70 dark:bg-teal-950/40 text-teal-900 dark:text-teal-200'
                    : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <span className="flex items-center gap-2.5 font-medium">
                  <Mic className="w-4 h-4" />
                  Microphone
                </span>
                <span className="text-xs font-medium">
                  {!MIC_STT_ENABLED ? 'Unavailable' : micEnabled ? 'Start Listening' : 'Text Mode'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setCameraEnabled((v) => !v)}
                className={`flex items-center justify-between px-4 py-3 rounded-lg border text-sm transition-colors ${
                  cameraEnabled
                    ? 'border-teal-600 bg-teal-50/70 dark:bg-teal-950/40 text-teal-900 dark:text-teal-200'
                    : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <span className="flex items-center gap-2.5 font-medium">
                  <Camera className="w-4 h-4" />
                  Teacher Camera
                </span>
                <span className="text-xs font-medium">{cameraEnabled ? 'Start On' : 'Start Off'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Right: Active Student Roster Preview & Launch */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div>
            <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
              Your AI Students
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Each student adapts dynamically to your explanations and remembers the full lesson transcript.
            </p>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {activeStudents.map((student) => (
              <div key={student.id} className="py-3.5 first:pt-0 last:pb-0 flex items-start gap-3.5">
                <img
                  src={student.avatarUrl}
                  alt={student.name}
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 rounded-xl object-cover shrink-0 bg-slate-100 dark:bg-slate-800"
                />
                <div className="min-w-0">
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                      {student.name}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {student.role} · {student.voiceLabel}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                    {student.personality}
                  </p>
                </div>
              </div>
            ))}
          </div>

          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
            <div className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
              <div className="flex justify-between">
                <span>Topic</span>
                <span className="font-medium text-slate-900 dark:text-slate-100 truncate max-w-[200px]">
                  {useCustom ? customTopic || 'Custom Topic' : selectedTopic}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Duration & Level</span>
                <span className="font-medium text-slate-900 dark:text-slate-100 font-mono tabular-nums">
                  {durationMinutes} min · {difficulty}
                </span>
              </div>
            </div>

            <button
              type="submit"
              className="w-full py-3 px-5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-sm transition-colors flex items-center justify-center gap-2"
            >
              <Play className="w-4 h-4 fill-current" />
              Enter AI Practice Classroom
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};

import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  Award,
  ArrowRight,
  Clock,
  Quote,
  Video,
  Trash2,
} from 'lucide-react';
import { TeachingSessionRecord, formatTimeMMSS } from '../types';

interface TeachingReportsViewProps {
  sessions: TeachingSessionRecord[];
  selectedSessionId: string | null;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onStartNextPractice: (subject: string, topic: string) => void;
}

export const TeachingReportsView: React.FC<TeachingReportsViewProps> = ({
  sessions,
  selectedSessionId,
  onSelectSession,
  onDeleteSession,
  onStartNextPractice,
}) => {
  const [filterMode, setFilterMode] = useState<'all' | 'real' | 'demo'>('all');

  const filteredSessions = useMemo(() => {
    const sorted = [...sessions].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    if (filterMode === 'real') return sorted.filter((s) => !s.isDemo);
    if (filterMode === 'demo') return sorted.filter((s) => s.isDemo);
    return sorted;
  }, [sessions, filterMode]);

  const activeSession =
    filteredSessions.find((s) => s.id === selectedSessionId) || filteredSessions[0] || null;

  if (sessions.length === 0) {
    return (
      <div className="max-w-[900px] mx-auto px-4 sm:px-6 lg:px-8 py-16 text-center space-y-4">
        <h2 className="font-display font-bold text-2xl text-slate-900 dark:text-slate-100">
          No teaching reports yet
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
          Complete an AI Practice session to receive an evidence-based evaluation report covering Communication, Concept Accuracy, Explanation Clarity, and Engagement.
        </p>
        <button
          onClick={() => onStartNextPractice('Computer Science', 'Loops')}
          className="px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium inline-flex items-center gap-2"
        >
          Start AI Practice
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    );
  }

  const r = activeSession?.report;

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8">
      <div className="grid lg:grid-cols-12 gap-6 items-start">
        {/* Session Selector List */}
        <aside className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
            <h2 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
              Session History
            </h2>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'real', label: 'Real' },
                  { id: 'demo', label: 'Demo' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterMode(tab.id)}
                  className={`py-1.5 rounded-md text-xs font-medium transition-colors ${
                    filterMode === tab.id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[650px] overflow-y-auto">
            {filteredSessions.length === 0 ? (
              <div className="p-5 text-xs text-slate-500">No sessions match this filter.</div>
            ) : (
              filteredSessions.map((s) => {
                const selected = activeSession?.id === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => onSelectSession(s.id)}
                    className={`w-full text-left p-4 transition-colors ${
                      selected
                        ? 'bg-indigo-50/70 dark:bg-indigo-950/40'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-semibold text-sm text-slate-900 dark:text-slate-100 truncate">
                        {s.config.topic}
                      </div>
                      <span className="font-mono tabular-nums text-sm font-bold text-indigo-600 dark:text-indigo-400 shrink-0">
                        {s.report.overallScore !== null ? `${s.report.overallScore}` : 'N/A'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      {s.isDemo ? 'Demo · ' : ''}
                      {s.config.difficulty} · {formatTimeMMSS(s.durationSeconds)} ·{' '}
                      {new Date(s.createdAt).toLocaleDateString()}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Detailed Evidence Report */}
        {activeSession && r && (
          <div className="lg:col-span-8 space-y-6">
            {/* Summary Banner */}
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {activeSession.isDemo ? 'Demonstration Record · Excluded from Qualification · ' : ''}
                    {activeSession.config.subject} · {activeSession.config.difficulty} ·{' '}
                    {activeSession.config.language}
                  </div>
                  <h2 className="font-display font-bold text-2xl text-slate-900 dark:text-slate-100 mt-1">
                    {activeSession.config.topic} Evaluation
                  </h2>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right">
                    <div className="text-xs text-slate-500 dark:text-slate-400">Overall Score</div>
                    <div className="font-mono tabular-nums text-3xl font-bold text-indigo-600 dark:text-indigo-400">
                      {r.overallScore !== null ? r.overallScore : '—'}
                      {r.overallScore !== null && (
                        <span className="text-sm font-normal text-slate-400">/100</span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {r.insufficientEvidence ? (
                <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-sm text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                  <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">Insufficient Teaching Evidence</div>
                    <p className="text-xs mt-1 leading-relaxed">
                      {r.insufficientReason ||
                        'The transcript did not contain enough teacher explanations to produce a full evidence-based rubric evaluation.'}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                  <div className="inline-flex items-center gap-1.5 font-medium">
                    {activeSession.isDemo ? (
                      <span className="text-amber-700 dark:text-amber-400">
                        Demo session (does not count toward qualification)
                      </span>
                    ) : r.qualifiesForRubric ? (
                      <span className="text-teal-700 dark:text-teal-400 inline-flex items-center gap-1">
                        <Award className="w-4 h-4" />
                        Meets qualifying rubric (70+ overall & 75%+ accuracy)
                      </span>
                    ) : (
                      <span className="text-slate-600 dark:text-slate-400">
                        Needs 70+ overall and 75%+ accuracy to count as a qualifying session
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() =>
                        onStartNextPractice(activeSession.config.subject, activeSession.config.topic)
                      }
                      className="text-indigo-600 dark:text-indigo-400 font-medium hover:underline"
                    >
                      Practice Topic Again
                    </button>
                    <button
                      onClick={() => onDeleteSession(activeSession.id)}
                      className="text-slate-400 hover:text-red-600 inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete
                    </button>
                  </div>
                </div>
              )}

              {/* Rubric Matrix */}
              <div className="grid sm:grid-cols-2 gap-4 pt-2">
                {(
                  [
                    { label: 'Communication Skills', metric: r.rubric.communication, bar: 'bg-indigo-600' },
                    { label: 'Concept Accuracy', metric: r.rubric.conceptAccuracy, bar: 'bg-teal-600' },
                    { label: 'Explanation Clarity', metric: r.rubric.explanationClarity, bar: 'bg-blue-600' },
                    { label: 'Student Engagement', metric: r.rubric.engagement, bar: 'bg-slate-700 dark:bg-slate-300' },
                  ] as const
                ).map(({ label, metric, bar }) => (
                  <div
                    key={label}
                    className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 space-y-2"
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        {label} ({metric.weight}%)
                      </span>
                      <span className="font-mono tabular-nums text-sm font-bold text-slate-900 dark:text-slate-100">
                        {metric.score !== null ? `${metric.score}%` : '—'}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${bar}`}
                        style={{ width: `${metric.score ?? 0}%` }}
                      />
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      {metric.rationale}
                    </p>
                  </div>
                ))}
              </div>
            </section>

            {/* Conceptual Mistakes & Evidence */}
            <section className="grid md:grid-cols-2 gap-6">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
                <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
                  Mistakes & Corrections
                </h3>
                {r.mistakesAndCorrections.length === 0 ? (
                  <p className="text-xs text-teal-700 dark:text-teal-400 inline-flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    No clear conceptual inaccuracies detected in the recorded transcript.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {r.mistakesAndCorrections.map((m, i) => (
                      <div key={i} className="text-xs space-y-1 pb-3 border-b border-slate-100 dark:border-slate-800 last:border-0 last:pb-0">
                        <div className="font-mono tabular-nums text-slate-500">[{m.timestamp}]</div>
                        <div className="font-medium text-red-700 dark:text-red-400">{m.mistake}</div>
                        <div className="text-slate-600 dark:text-slate-300">
                          <strong>Correction:</strong> {m.correction}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
                <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
                  Key Timestamps
                </h3>
                {r.keyTimestamps.length === 0 ? (
                  <p className="text-xs text-slate-500">No milestone timestamps recorded.</p>
                ) : (
                  <ul className="space-y-2 text-xs">
                    {r.keyTimestamps.map((kt, i) => (
                      <li key={i} className="flex items-start gap-2.5">
                        <span className="font-mono tabular-nums text-indigo-600 dark:text-indigo-400 font-semibold inline-flex items-center gap-1 shrink-0">
                          <Clock className="w-3 h-3" /> {kt.time}
                        </span>
                        <span className="text-slate-700 dark:text-slate-300">{kt.event}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>

            {/* Verbatim Transcript Evidence */}
            {r.transcriptEvidence.length > 0 && (
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
                <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100 inline-flex items-center gap-2">
                  <Quote className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  Evidence from Actual Transcript
                </h3>
                <div className="space-y-3">
                  {r.transcriptEvidence.map((ev, i) => (
                    <div
                      key={i}
                      className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-800/50 text-xs space-y-1"
                    >
                      <div className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                        [{ev.timestamp}] {ev.speaker}
                      </div>
                      <blockquote className="text-sm text-slate-900 dark:text-slate-100 italic">
                        "{ev.quote}"
                      </blockquote>
                      <div className="text-slate-600 dark:text-slate-300">{ev.impact}</div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Simulated Student Understanding & Next Goals */}
            <section className="grid md:grid-cols-2 gap-6">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
                <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
                  Simulated Student Understanding
                </h3>
                <div className="space-y-3">
                  {(r.studentUnderstanding || []).map((su: any, i: number) => (
                    <div key={i} className="space-y-1 text-xs">
                      <div className="flex justify-between font-medium text-slate-800 dark:text-slate-200">
                        <span>{su.name}</span>
                        <span className="font-mono tabular-nums">{su.level ?? su.understanding ?? 0}%</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-teal-600 rounded-full"
                          style={{ width: `${su.level ?? su.understanding ?? 0}%` }}
                        />
                      </div>
                      {su.takeaway && (
                        <div className="text-slate-500 dark:text-slate-400">{su.takeaway}</div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
                <div>
                  <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
                    Recommendations & Next Goals
                  </h3>
                </div>
                <div className="space-y-3 text-xs">
                  <div>
                    <div className="font-semibold text-indigo-700 dark:text-indigo-400 mb-1">
                      Personalized Recommendations
                    </div>
                    <ul className="space-y-1 text-slate-700 dark:text-slate-300">
                      {r.recommendations.map((rec, i) => (
                        <li key={i}>• {rec}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <div className="font-semibold text-teal-700 dark:text-teal-400 mb-1">
                      Goals for Next Practice Session
                    </div>
                    <ul className="space-y-1 text-slate-700 dark:text-slate-300">
                      {r.nextSessionGoals.map((g, i) => (
                        <li key={i}>• {g}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            </section>

            {/* Observable Camera Check (Non-inferential) */}
            {r.cameraObservation && (
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-2">
                <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100 inline-flex items-center gap-2">
                  <Video className="w-4 h-4 text-slate-500" />
                  Observable Camera Presentation Check
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Evaluates visible framing and lighting only. Never infers personality, emotion, confidence, or intelligence.
                </p>
                <div className="grid sm:grid-cols-3 gap-4 pt-2 text-xs">
                  <div>
                    <div className="font-semibold text-slate-700 dark:text-slate-300">Framing</div>
                    <div className="text-slate-600 dark:text-slate-400 mt-0.5">{r.cameraObservation.framing}</div>
                  </div>
                  <div>
                    <div className="font-semibold text-slate-700 dark:text-slate-300">Lighting</div>
                    <div className="text-slate-600 dark:text-slate-400 mt-0.5">{r.cameraObservation.lighting}</div>
                  </div>
                  <div>
                    <div className="font-semibold text-slate-700 dark:text-slate-300">Visibility</div>
                    <div className="text-slate-600 dark:text-slate-400 mt-0.5">{r.cameraObservation.visibility}</div>
                  </div>
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

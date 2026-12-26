import React, { useMemo, useState } from 'react';
import { Award, CheckCircle2, Lock, Loader2, ArrowRight, XCircle } from 'lucide-react';
import {
  AssessmentQuestion,
  ASSETS,
  PREDEFINED_TOPICS,
  TeachingSessionRecord,
  TopicQualificationState,
} from '../types';

interface ProgressQualificationViewProps {
  sessions: TeachingSessionRecord[];
  qualifications: Record<string, TopicQualificationState>;
  onUpdateQualification: (topic: string, next: TopicQualificationState) => void;
  onStartTopicPractice: (subject: string, topic: string) => void;
}

export const ProgressQualificationView: React.FC<ProgressQualificationViewProps> = ({
  sessions,
  qualifications,
  onUpdateQualification,
  onStartTopicPractice,
}) => {
  const [activeAssessmentTopic, setActiveAssessmentTopic] = useState<string | null>(null);
  const [questions, setQuestions] = useState<AssessmentQuestion[]>([]);
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, number>>({});
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [assessmentError, setAssessmentError] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<{
    correctCount: number;
    passed: boolean;
  } | null>(null);

  // ONLY real (non-demo) sessions count toward Peer Teacher Qualification
  const realSessions = useMemo(() => sessions.filter((s) => !s.isDemo), [sessions]);

  const allTopics = useMemo(() => {
    const names = new Set(PREDEFINED_TOPICS.map((t) => t.topic));
    realSessions.forEach((s) => names.add(s.config.topic));
    return Array.from(names);
  }, [realSessions]);

  const topicStats = useMemo(() => {
    return allTopics.map((topic) => {
      const predefined = PREDEFINED_TOPICS.find((t) => t.topic === topic);
      const topicReal = realSessions.filter((s) => s.config.topic === topic);
      const qualifyingSessions = topicReal.filter(
        (s) =>
          !s.report.insufficientEvidence &&
          (s.report.overallScore ?? 0) >= 70 &&
          (s.report.rubric.conceptAccuracy.score ?? 0) >= 75
      );
      const avgOverall = topicReal.length
        ? Math.round(
            topicReal.reduce((sum, s) => sum + (s.report.overallScore ?? 0), 0) / topicReal.length
          )
        : 0;
      const avgAcc = topicReal.length
        ? Math.round(
            topicReal.reduce(
              (sum, s) => sum + (s.report.rubric.conceptAccuracy.score ?? 0),
              0
            ) / topicReal.length
          )
        : 0;
      const state = qualifications[topic];
      const sessionsMet = qualifyingSessions.length >= 10;
      const assessmentPassed = Boolean(state?.assessmentPassed);
      const badgeUnlocked = sessionsMet && assessmentPassed;

      return {
        topic,
        subject: predefined?.subject || topicReal[0]?.config.subject || 'Custom Subject',
        totalReal: topicReal.length,
        qualifyingCount: qualifyingSessions.length,
        avgOverall,
        avgAcc,
        sessionsMet,
        assessmentPassed,
        badgeUnlocked,
      };
    });
  }, [allTopics, realSessions, qualifications]);

  const startFinalAssessment = async (topic: string, subject: string) => {
    setActiveAssessmentTopic(topic);
    setQuestions([]);
    setSelectedAnswers({});
    setSubmittedResult(null);
    setAssessmentError(null);
    setLoadingQuestions(true);
    try {
      const res = await fetch('/api/assessment/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic, subject, difficulty: 'Intermediate' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load assessment questions.');
      setQuestions(data.questions || []);
    } catch (err: any) {
      setAssessmentError(err.message || 'Could not reach Gemini assessment generator.');
    } finally {
      setLoadingQuestions(false);
    }
  };

  const handleSubmitAssessment = () => {
    if (!activeAssessmentTopic || questions.length === 0) return;
    let correctCount = 0;
    for (const q of questions) {
      if (selectedAnswers[q.id] === q.correctIndex) correctCount += 1;
    }
    const passed = correctCount === questions.length && questions.length === 3;
    setSubmittedResult({ correctCount, passed });
    const stat = topicStats.find((s) => s.topic === activeAssessmentTopic);
    if (passed) {
      onUpdateQualification(activeAssessmentTopic, {
        topic: activeAssessmentTopic,
        assessmentPassed: true,
        assessmentPassedAt: new Date().toISOString(),
        assessmentScore: correctCount,
        badgeUnlocked: Boolean(stat?.sessionsMet),
      });
    }
  };

  return (
    <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8 space-y-8">
      {/* Header & Criteria */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 sm:p-8 grid lg:grid-cols-12 gap-6 items-center">
        <div className="lg:col-span-9 space-y-2.5">
          <h2 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
            Peer Teacher Qualification
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl leading-relaxed">
            Qualification is tracked per topic using verified practice sessions only. Demo data is strictly excluded from all counts below.
          </p>
          <div className="pt-2 flex flex-wrap gap-x-6 gap-y-2 text-xs sm:text-sm text-slate-700 dark:text-slate-300">
            <span>1. Complete <strong>10 qualifying sessions</strong> per topic</span>
            <span>2. Achieve <strong>70%+ overall</strong> and <strong>75%+ concept accuracy</strong></span>
            <span>3. Answer <strong>3/3 final assessment</strong> questions accurately</span>
          </div>
        </div>
        <div className="lg:col-span-3 flex justify-center lg:justify-end">
          <img
            src={ASSETS.badgePeerTeacher}
            alt="TeachRelay Peer Educator hexagonal anodized aluminum badge"
            referrerPolicy="no-referrer"
            className="w-28 h-28 rounded-2xl object-cover border border-slate-200 dark:border-slate-700"
          />
        </div>
      </section>

      {/* Topic Grid */}
      <section className="grid md:grid-cols-2 lg:grid-cols-3 gap-5">
        {topicStats.map((stat) => {
          const pct = Math.min(100, Math.round((stat.qualifyingCount / 10) * 100));
          return (
            <div
              key={stat.topic}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">{stat.subject}</div>
                    <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100 mt-0.5">
                      {stat.topic}
                    </h3>
                  </div>
                  {stat.badgeUnlocked ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-teal-700 dark:text-teal-400 whitespace-nowrap">
                      <Award className="w-4 h-4" />
                      Qualified
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs text-slate-400 whitespace-nowrap">
                      <Lock className="w-3.5 h-3.5" />
                      In progress
                    </span>
                  )}
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className="text-slate-600 dark:text-slate-400">Qualifying sessions</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                      {stat.qualifyingCount} / 10
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        stat.sessionsMet ? 'bg-teal-600' : 'bg-indigo-600'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs pt-1">
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Avg Overall</div>
                    <div className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                      {stat.totalReal > 0 ? `${stat.avgOverall}/100` : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Avg Accuracy</div>
                    <div className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                      {stat.totalReal > 0 ? `${stat.avgAcc}%` : '—'}
                    </div>
                  </div>
                </div>

                <div className="text-xs flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
                  {stat.assessmentPassed ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                      <span>Final assessment passed (3/3)</span>
                    </>
                  ) : (
                    <span>Final assessment: 3/3 required</span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  onClick={() => onStartTopicPractice(stat.subject, stat.topic)}
                  className="flex-1 py-2 px-3 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-xs font-medium text-slate-900 dark:text-slate-100 transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap"
                >
                  Practice
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => startFinalAssessment(stat.topic, stat.subject)}
                  className="flex-1 py-2 px-3 rounded-lg border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 text-xs font-medium text-indigo-700 dark:text-indigo-300 transition-colors whitespace-nowrap"
                >
                  {stat.assessmentPassed ? 'Retake Quiz' : 'Final Quiz'}
                </button>
              </div>
            </div>
          );
        })}
      </section>

      {/* Final Assessment Modal */}
      {activeAssessmentTopic && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-2xl w-full p-6 space-y-5 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="font-display font-bold text-lg text-slate-900 dark:text-slate-100">
                  Final Peer Teacher Assessment — {activeAssessmentTopic}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Generated by Gemini. Answer all 3 questions correctly to clear the assessment requirement.
                </p>
              </div>
              <button
                onClick={() => setActiveAssessmentTopic(null)}
                className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 px-2 py-1"
              >
                Close
              </button>
            </div>

            {loadingQuestions && (
              <div className="py-12 flex flex-col items-center justify-center gap-3 text-slate-500">
                <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
                <span className="text-sm">Generating 3 conceptual verification questions...</span>
              </div>
            )}

            {assessmentError && (
              <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
                {assessmentError}
              </div>
            )}

            {!loadingQuestions && questions.length > 0 && (
              <div className="space-y-6">
                {questions.map((q, idx) => {
                  const chosen = selectedAnswers[q.id];
                  const isCorrect = submittedResult && chosen === q.correctIndex;
                  const isWrong = submittedResult && chosen !== q.correctIndex;
                  return (
                    <div key={q.id} className="space-y-2.5">
                      <div className="font-medium text-sm text-slate-900 dark:text-slate-100">
                        {idx + 1}. {q.question}
                      </div>
                      <div className="space-y-2">
                        {q.options.map((opt, optIdx) => {
                          const picked = chosen === optIdx;
                          let style =
                            'border-slate-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-700';
                          if (submittedResult) {
                            if (optIdx === q.correctIndex) {
                              style =
                                'border-teal-600 bg-teal-50 dark:bg-teal-950/40 text-teal-900 dark:text-teal-200';
                            } else if (picked && optIdx !== q.correctIndex) {
                              style =
                                'border-red-500 bg-red-50 dark:bg-red-950/40 text-red-900 dark:text-red-200';
                            }
                          } else if (picked) {
                            style =
                              'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-900 dark:text-indigo-200';
                          }
                          return (
                            <button
                              key={optIdx}
                              type="button"
                              disabled={Boolean(submittedResult)}
                              onClick={() =>
                                setSelectedAnswers((prev) => ({ ...prev, [q.id]: optIdx }))
                              }
                              className={`w-full text-left px-3.5 py-2.5 rounded-lg border text-xs sm:text-sm transition-colors ${style}`}
                            >
                              {opt}
                            </button>
                          );
                        })}
                      </div>
                      {submittedResult && (
                        <div className="text-xs text-slate-600 dark:text-slate-400 flex items-start gap-1.5 pt-1">
                          {isCorrect ? (
                            <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0 mt-0.5" />
                          ) : isWrong ? (
                            <XCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                          ) : null}
                          <span>{q.explanation}</span>
                        </div>
                      )}
                    </div>
                  );
                })}

                {!submittedResult ? (
                  <button
                    onClick={handleSubmitAssessment}
                    disabled={Object.keys(selectedAnswers).length < questions.length}
                    className="w-full py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-sm font-semibold transition-colors"
                  >
                    Submit Assessment
                  </button>
                ) : (
                  <div
                    className={`p-4 rounded-xl border text-sm space-y-1 ${
                      submittedResult.passed
                        ? 'border-teal-300 bg-teal-50 dark:bg-teal-950/40 dark:border-teal-800 text-teal-900 dark:text-teal-200'
                        : 'border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                    }`}
                  >
                    <div className="font-semibold">
                      Score: {submittedResult.correctCount} / {questions.length}{' '}
                      {submittedResult.passed ? '— Assessment Passed!' : '— Review & Retry'}
                    </div>
                    <p className="text-xs">
                      {submittedResult.passed
                        ? 'Your assessment requirement for this topic is now verified. Complete 10 qualifying sessions to unlock the full Peer Educator badge.'
                        : 'All 3 answers must be correct to qualify. Review the explanations above and try a new set whenever ready.'}
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

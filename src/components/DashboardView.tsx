import React, { useMemo } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  BarChart,
  Bar,
} from 'recharts';
import { ArrowRight, Play, RotateCcw } from 'lucide-react';
import {
  ASSETS,
  NavTab,
  PREDEFINED_TOPICS,
  TeachingSessionRecord,
  TopicQualificationState,
} from '../types';

interface DashboardViewProps {
  sessions: TeachingSessionRecord[];
  qualifications: Record<string, TopicQualificationState>;
  hasDemoData: boolean;
  onLoadDemo: () => void;
  onClearDemo: () => void;
  onNavigate: (tab: NavTab) => void;
  onOpenReport: (sessionId: string) => void;
  onQuickStartTopic: (subject: string, topic: string) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  sessions,
  qualifications,
  hasDemoData,
  onLoadDemo,
  onClearDemo,
  onNavigate,
  onOpenReport,
  onQuickStartTopic,
}) => {
  const realSessions = useMemo(() => sessions.filter((s) => !s.isDemo), [sessions]);

  const metrics = useMemo(() => {
    const scored = sessions.filter((s) => s.report.overallScore !== null);
    const avgScore = scored.length
      ? Math.round(scored.reduce((sum, s) => sum + (s.report.overallScore || 0), 0) / scored.length)
      : null;
    const totalMinutes = Math.round(
      sessions.reduce((sum, s) => sum + s.durationSeconds, 0) / 60
    );
    const avgAccuracy = scored.length
      ? Math.round(
          scored.reduce((sum, s) => sum + (s.report.rubric.conceptAccuracy.score || 0), 0) /
            scored.length
        )
      : null;
    return {
      totalCompleted: sessions.length,
      realCompleted: realSessions.length,
      avgScore,
      totalMinutes,
      avgAccuracy,
    };
  }, [sessions, realSessions]);

  const trendData = useMemo(() => {
    return [...sessions]
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      .map((s, idx) => ({
        name: `S${idx + 1}`,
        topic: s.config.topic,
        overall: s.report.overallScore ?? 0,
        accuracy: s.report.rubric.conceptAccuracy.score ?? 0,
        clarity: s.report.rubric.explanationClarity.score ?? 0,
      }));
  }, [sessions]);

  const topicBreakdown = useMemo(() => {
    return PREDEFINED_TOPICS.map((t) => {
      const topicReal = realSessions.filter((s) => s.config.topic === t.topic);
      const qualifyingReal = topicReal.filter((s) => s.report.qualifiesForRubric);
      const topicAll = sessions.filter((s) => s.config.topic === t.topic && s.report.overallScore !== null);
      const avg = topicAll.length
        ? Math.round(topicAll.reduce((a, b) => a + (b.report.overallScore || 0), 0) / topicAll.length)
        : 0;
      return {
        topic: t.topic,
        shortName: t.topic.length > 14 ? `${t.topic.slice(0, 12)}…` : t.topic,
        subject: t.subject,
        avgScore: avg,
        qualifyingCount: qualifyingReal.length,
        badgeUnlocked: Boolean(qualifications[t.topic]?.badgeUnlocked),
      };
    });
  }, [sessions, realSessions, qualifications]);

  const latestInsights = useMemo(() => {
    const latest = [...sessions].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    )[0];
    if (!latest) return null;
    return {
      strengths: latest.report.strengths.slice(0, 3),
      weaknesses: latest.report.weaknesses.slice(0, 3),
      recommendations: latest.report.recommendations.slice(0, 2),
      topic: latest.config.topic,
      isDemo: latest.isDemo,
    };
  }, [sessions]);

  const recentSessions = useMemo(
    () =>
      [...sessions]
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 5),
    [sessions]
  );

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8 space-y-8">
      {/* Hero Split Banner */}
      <section className="grid lg:grid-cols-12 gap-6 items-stretch bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-between gap-6">
          <div className="space-y-3">
            <div className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
              Learn. Teach. Inspire.
            </div>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100 text-balance">
              Master any concept by teaching AI students, then lead real peer classrooms.
            </h2>
            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400 max-w-2xl leading-relaxed">
              Practice live with Zahid, Sara, and Ahmed using an interactive whiteboard and Python sandbox. Earn evidence-based Gemini evaluations, qualify as a peer teacher, and teach real learners with AI supervision.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={() => onNavigate('practice')}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium transition-colors whitespace-nowrap"
            >
              <Play className="w-4 h-4 fill-current" />
              Start AI Practice
            </button>
            <button
              onClick={() => onNavigate('classroom')}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium transition-colors whitespace-nowrap"
            >
              Open Real Classroom
              <ArrowRight className="w-4 h-4" />
            </button>
            {hasDemoData ? (
              <button
                onClick={onClearDemo}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Remove Demo Data
              </button>
            ) : (
              sessions.length === 0 && (
                <button
                  onClick={onLoadDemo}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline transition-colors"
                >
                  Explore Sample Demo Data
                </button>
              )
            )}
          </div>
        </div>
        <div className="lg:col-span-5 relative min-h-[220px] bg-slate-100 dark:bg-slate-800">
          <img
            src={ASSETS.heroWorkspace}
            alt="Bright modern university seminar studio where students collaborate around a glass whiteboard"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/65 via-slate-950/15 to-transparent flex items-end p-5">
            <div className="text-white text-xs sm:text-sm space-y-0.5">
              <div className="font-semibold">3-Stage Peer Educator Pathway</div>
              <div className="text-slate-200">AI Practice · Rubric Evaluation · Supervised Real Class</div>
            </div>
          </div>
        </div>
      </section>

      {/* KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Completed Sessions</div>
          <div className="mt-1.5 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {metrics.totalCompleted}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {metrics.realCompleted} qualifying · {sessions.length - realSessions.length} demo
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Average Teaching Score</div>
          <div className="mt-1.5 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-indigo-600 dark:text-indigo-400">
            {metrics.avgScore !== null ? `${metrics.avgScore}` : '—'}
            {metrics.avgScore !== null && <span className="text-base font-normal text-slate-400">/100</span>}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Target 70+ overall to qualify
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Concept Accuracy</div>
          <div className="mt-1.5 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-teal-600 dark:text-teal-400">
            {metrics.avgAccuracy !== null ? `${metrics.avgAccuracy}%` : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Target 75%+ accuracy (35% weight)
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Total Teaching Time</div>
          <div className="mt-1.5 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {metrics.totalMinutes}
            <span className="text-base font-normal text-slate-400 ml-1">min</span>
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Across practice evaluations
          </div>
        </div>
      </section>

      {/* Notice when Demo Data is visible */}
      {hasDemoData && (
        <div className="px-4 py-3 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-amber-900 dark:text-amber-200">
          <span>
            <strong>Demo preview active:</strong> Sample sessions are clearly labeled as Demo and never count toward your Peer Teacher Qualification progress.
          </span>
          <button
            onClick={onClearDemo}
            className="font-medium underline underline-offset-2 whitespace-nowrap hover:text-amber-700 dark:hover:text-amber-100"
          >
            Clear demo sessions
          </button>
        </div>
      )}

      {/* Charts & Insights */}
      {sessions.length > 0 ? (
        <section className="grid lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
                  Performance Trajectory
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Overall teaching score and concept accuracy across sessions
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs text-slate-500 dark:text-slate-400">
                <span className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-indigo-600 inline-block" /> Overall
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-teal-500 inline-block" /> Accuracy
                </span>
              </div>
            </div>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trendData} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                  <defs>
                    <linearGradient id="trOverall" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#4f46e5" stopOpacity={0.22} />
                      <stop offset="95%" stopColor="#4f46e5" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" />
                  <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#64748b' }} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 12, fill: '#64748b' }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'rgba(15, 23, 42, 0.94)',
                      border: 'none',
                      borderRadius: '8px',
                      color: '#f8fafc',
                      fontSize: '12px',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="overall"
                    name="Overall Score"
                    stroke="#4f46e5"
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#trOverall)"
                  />
                  <Area
                    type="monotone"
                    dataKey="accuracy"
                    name="Concept Accuracy"
                    stroke="#14b8a6"
                    strokeWidth={2}
                    fillOpacity={0}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
            <div className="mb-4">
              <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
                Topic-Wise Mastery
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Average evaluation score per programming topic
              </p>
            </div>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={topicBreakdown} margin={{ top: 8, right: 8, left: -18, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" />
                  <XAxis dataKey="shortName" tick={{ fontSize: 11, fill: '#64748b' }} interval={0} angle={-18} textAnchor="end" height={48} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 12, fill: '#64748b' }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'rgba(15, 23, 42, 0.94)',
                      border: 'none',
                      borderRadius: '8px',
                      color: '#f8fafc',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="avgScore" name="Avg Score" fill="#3b82f6" radius={[5, 5, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </section>
      ) : (
        <section className="bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 rounded-xl p-10 text-center space-y-4">
          <div className="max-w-md mx-auto space-y-2">
            <h3 className="font-display font-semibold text-lg text-slate-900 dark:text-slate-100">
              No practice sessions recorded yet
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Launch your first AI Practice session to generate live transcripts, interactive performance charts, and evidence-based rubric evaluations.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={() => onNavigate('practice')}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium transition-colors"
            >
              Start First Session
            </button>
            <button
              onClick={onLoadDemo}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium transition-colors"
            >
              Load Clearly Labeled Demo Data
            </button>
          </div>
        </section>
      )}

      {/* Recent History & Coaching Insights */}
      <section className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
              Recent Sessions
            </h3>
            <button
              onClick={() => onNavigate('reports')}
              className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              View all reports
            </button>
          </div>
          {recentSessions.length === 0 ? (
            <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
              Completed sessions will appear here with direct links to their full rubric evaluation reports.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                    <th className="text-left font-medium px-6 py-3">Topic</th>
                    <th className="text-left font-medium px-4 py-3">Mode</th>
                    <th className="text-right font-medium px-4 py-3">Score</th>
                    <th className="text-right font-medium px-4 py-3">Accuracy</th>
                    <th className="text-right font-medium px-6 py-3">Report</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {recentSessions.map((s) => (
                    <tr
                      key={s.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                    >
                      <td className="px-6 py-3.5">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {s.config.topic}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {s.config.difficulty} · {s.config.language} ·{' '}
                          {new Date(s.createdAt).toLocaleDateString()}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-xs text-slate-600 dark:text-slate-300">
                        {s.isDemo ? 'Demo' : s.report.qualifiesForRubric ? 'Qualifying' : 'Practice'}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {s.report.overallScore !== null ? `${s.report.overallScore}/100` : 'N/A'}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {s.report.rubric.conceptAccuracy.score !== null
                          ? `${s.report.rubric.conceptAccuracy.score}%`
                          : 'N/A'}
                      </td>
                      <td className="px-6 py-3.5 text-right">
                        <button
                          onClick={() => onOpenReport(s.id)}
                          className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
                        >
                          Open
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div>
            <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
              Strengths & Next Focus
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {latestInsights
                ? `From your latest session on ${latestInsights.topic}${latestInsights.isDemo ? ' (Demo)' : ''}`
                : 'Quick-start recommended topics to build teaching momentum'}
            </p>
          </div>

          {latestInsights ? (
            <div className="space-y-4 text-sm">
              <div>
                <div className="text-xs font-semibold text-teal-700 dark:text-teal-400 mb-1.5">
                  Strengths observed
                </div>
                <ul className="space-y-1 text-slate-700 dark:text-slate-300">
                  {latestInsights.strengths.map((item, i) => (
                    <li key={i}>• {item}</li>
                  ))}
                </ul>
              </div>
              <div>
                <div className="text-xs font-semibold text-amber-700 dark:text-amber-400 mb-1.5">
                  Areas to improve
                </div>
                <ul className="space-y-1 text-slate-700 dark:text-slate-300">
                  {latestInsights.weaknesses.length > 0 ? (
                    latestInsights.weaknesses.map((item, i) => <li key={i}>• {item}</li>)
                  ) : (
                    <li className="text-slate-500">Complete a longer session for deeper feedback.</li>
                  )}
                </ul>
              </div>
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
                <div className="text-xs font-semibold text-indigo-700 dark:text-indigo-400 mb-1.5">
                  Recommended next step
                </div>
                <p className="text-slate-700 dark:text-slate-300 text-xs sm:text-sm leading-relaxed">
                  {latestInsights.recommendations[0] ||
                    'Teach a 10-minute session on Loops or Functions and address every raised hand by name.'}
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {PREDEFINED_TOPICS.slice(0, 4).map((t) => (
                <button
                  key={t.topic}
                  onClick={() => onQuickStartTopic(t.subject, t.topic)}
                  className="w-full text-left px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-700 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      {t.topic}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 line-clamp-1">
                      {t.description}
                    </div>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                </button>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

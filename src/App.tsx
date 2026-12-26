import { useEffect, useState } from 'react';
import { AppShell } from './components/AppShell';
import { DashboardView } from './components/DashboardView';
import { PracticeSetupView } from './components/PracticeSetupView';
import { AIClassroomView } from './components/AIClassroomView';
import { TeachingReportsView } from './components/TeachingReportsView';
import { ProgressQualificationView } from './components/ProgressQualificationView';
import { RealPeerClassroomView } from './components/RealPeerClassroomView';
import { SettingsView } from './components/SettingsView';
import {
  AppSettings,
  NavTab,
  SessionConfig,
  TeachingSessionRecord,
  TopicQualificationState,
} from './types';
import {
  buildDemoSessions,
  loadQualifications,
  loadSessions,
  loadSettings,
  saveQualifications,
  saveSessions,
  saveSettings,
} from './storage';

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    try {
      const param = new URLSearchParams(window.location.search).get('tab');
      if (param === 'classroom' || param === 'practice' || param === 'progress' || param === 'reports' || param === 'settings') {
        return param as NavTab;
      }
    } catch {}
    return 'dashboard';
  });
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [sessions, setSessions] = useState<TeachingSessionRecord[]>(() => loadSessions());
  const [qualifications, setQualifications] = useState<Record<string, TopicQualificationState>>(
    () => loadQualifications()
  );

  const [activeSessionConfig, setActiveSessionConfig] = useState<SessionConfig | null>(null);
  const [setupPreset, setSetupPreset] = useState<{ subject: string; topic: string } | null>(null);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);

  // Sync Tailwind dark mode class
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [settings.theme]);

  const handleUpdateSettings = (next: AppSettings) => {
    setSettings(next);
    saveSettings(next);
  };

  const handleToggleTheme = () => {
    handleUpdateSettings({
      ...settings,
      theme: settings.theme === 'dark' ? 'light' : 'dark',
    });
  };

  const handleLoadDemo = () => {
    const demo = buildDemoSessions();
    const realOnly = sessions.filter((s) => !s.isDemo);
    const merged = [...realOnly, ...demo];
    setSessions(merged);
    saveSessions(merged);
  };

  const handleClearDemo = () => {
    const realOnly = sessions.filter((s) => !s.isDemo);
    setSessions(realOnly);
    saveSessions(realOnly);
  };

  const handleStartSession = (config: SessionConfig) => {
    setActiveSessionConfig(config);
  };

  const handleSessionComplete = (record: TeachingSessionRecord) => {
    const next = [record, ...sessions];
    setSessions(next);
    saveSessions(next);
    setActiveSessionConfig(null);
    setSelectedReportId(record.id);
    setActiveTab('reports');
  };

  const handleDeleteSession = (id: string) => {
    const next = sessions.filter((s) => s.id !== id);
    setSessions(next);
    saveSessions(next);
    if (selectedReportId === id) {
      setSelectedReportId(next[0]?.id || null);
    }
  };

  const handleUpdateQualification = (topic: string, state: TopicQualificationState) => {
    const next = { ...qualifications, [topic]: state };
    setQualifications(next);
    saveQualifications(next);
  };

  const handleResetAllData = () => {
    setSessions([]);
    setQualifications({});
    saveSessions([]);
    saveQualifications({});
    setSelectedReportId(null);
  };

  const handleQuickStartTopic = (subject: string, topic: string) => {
    setSetupPreset({ subject, topic });
    setActiveSessionConfig(null);
    setActiveTab('practice');
  };

  const hasDemoData = sessions.some((s) => s.isDemo);

  return (
    <AppShell
      activeTab={activeTab}
      onSelectTab={(tab) => {
        if (tab !== 'practice') setActiveSessionConfig(null);
        setActiveTab(tab);
      }}
      theme={settings.theme}
      onToggleTheme={handleToggleTheme}
      teacherName={settings.teacherName}
    >
      {activeTab === 'dashboard' && (
        <DashboardView
          sessions={sessions}
          qualifications={qualifications}
          hasDemoData={hasDemoData}
          onLoadDemo={handleLoadDemo}
          onClearDemo={handleClearDemo}
          onNavigate={setActiveTab}
          onOpenReport={(id) => {
            setSelectedReportId(id);
            setActiveTab('reports');
          }}
          onQuickStartTopic={handleQuickStartTopic}
        />
      )}

      {activeTab === 'practice' &&
        (activeSessionConfig ? (
          <AIClassroomView
            config={activeSessionConfig}
            settings={settings}
            onSessionComplete={handleSessionComplete}
            onExit={() => setActiveSessionConfig(null)}
          />
        ) : (
          <PracticeSetupView
            defaultDuration={settings.defaultDuration}
            initialSubject={setupPreset?.subject}
            initialTopic={setupPreset?.topic}
            onStartSession={handleStartSession}
          />
        ))}

      {activeTab === 'progress' && (
        <ProgressQualificationView
          sessions={sessions}
          qualifications={qualifications}
          onUpdateQualification={handleUpdateQualification}
          onStartTopicPractice={handleQuickStartTopic}
        />
      )}

      {activeTab === 'reports' && (
        <TeachingReportsView
          sessions={sessions}
          selectedSessionId={selectedReportId}
          onSelectSession={setSelectedReportId}
          onDeleteSession={handleDeleteSession}
          onStartNextPractice={handleQuickStartTopic}
        />
      )}

      {activeTab === 'classroom' && (
        <RealPeerClassroomView defaultName={settings.teacherName} />
      )}

      {activeTab === 'settings' && (
        <SettingsView
          settings={settings}
          onUpdateSettings={handleUpdateSettings}
          onResetAllData={handleResetAllData}
        />
      )}
    </AppShell>
  );
}

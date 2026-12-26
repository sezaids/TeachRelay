import React, { useEffect, useMemo, useState } from 'react';
import { Trash2, CheckCircle2, Volume2, RotateCcw, AlertTriangle, Square } from 'lucide-react';
import { AppSettings, DEFAULT_STUDENTS } from '../types';
import {
  classifyVoice,
  DESIRED_GENDER,
  getBrowserVoices,
  getStudentVoicePreviewText,
  getVoiceInventorySummary,
  resolveAllStudentVoices,
  speakPreviewWithVoice,
  VOICE_ROLE_LABEL,
} from '../voiceEngine';

interface SettingsViewProps {
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
  onResetAllData: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onUpdateSettings,
  onResetAllData,
}) => {
  const [savedNote, setSavedNote] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => getBrowserVoices());
  const [playingId, setPlayingId] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const sync = () => {
      const list = getBrowserVoices();
      if (list.length > 0) setVoices(list);
    };
    sync();
    window.speechSynthesis.addEventListener('voiceschanged', sync);
    const timer = window.setTimeout(sync, 450);
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', sync);
      window.clearTimeout(timer);
      try {
        window.speechSynthesis.cancel();
      } catch {}
    };
  }, []);

  const patch = (partial: Partial<AppSettings>) => {
    onUpdateSettings({ ...settings, ...partial });
    setSavedNote(true);
    window.setTimeout(() => setSavedNote(false), 1600);
  };

  const inventory = useMemo(() => getVoiceInventorySummary(voices), [voices]);
  const assignments = useMemo(
    () => resolveAllStudentVoices(voices, 'English', settings.voicePreferences),
    [voices, settings.voicePreferences]
  );

  const classifiedVoices = useMemo(() => voices.map(classifyVoice), [voices]);
  const currentLangPrefs = settings.voicePreferences?.english || {};

  const setStudentVoicePref = (studentId: string, voiceURI: string) => {
    const existing = settings.voicePreferences || { english: {} };
    const updatedEnglish = { ...(existing.english || {}) };
    if (!voiceURI) {
      delete updatedEnglish[studentId];
    } else {
      updatedEnglish[studentId] = voiceURI;
    }
    patch({
      voicePreferences: {
        english: updatedEnglish,
      },
    });
  };

  const resetEnglishVoices = () => {
    patch({
      voicePreferences: {
        english: {},
      },
    });
  };

  const handlePreview = (studentId: string) => {
    if (playingId === studentId) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
      setPlayingId(null);
      return;
    }
    setPlayingId(studentId);
    speakPreviewWithVoice(studentId, settings.voicePreferences, () => {
      setPlayingId((cur) => (cur === studentId ? null : cur));
    });
  };

  const activeLimitation = inventory.limitationEnglish;

  return (
    <div className="max-w-[820px] mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display font-bold text-2xl text-slate-900 dark:text-slate-100">
            Settings & Privacy
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
            Preferences, student voice configuration, and consent controls for TeachRelay.
          </p>
        </div>
        {savedNote && (
          <span className="text-xs font-medium text-teal-700 dark:text-teal-400 inline-flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" /> Saved
          </span>
        )}
      </div>

      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
        <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
          Profile & Defaults
        </h3>

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              Display Name
            </label>
            <input
              type="text"
              value={settings.teacherName}
              onChange={(e) => patch({ teacherName: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              Appearance
            </label>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
              {(['light', 'dark'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => patch({ theme: t })}
                  className={`py-2 rounded-md text-xs font-medium capitalize ${
                    settings.theme === t
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {t} Mode
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="max-w-xs">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
            Default Duration
          </label>
          <select
            value={settings.defaultDuration}
            onChange={(e) =>
              patch({ defaultDuration: Number(e.target.value) as 5 | 10 | 15 | 20 })
            }
            className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value={5}>5 minutes</option>
            <option value={10}>10 minutes</option>
            <option value={15}>15 minutes</option>
            <option value={20}>20 minutes</option>
          </select>
        </div>
      </section>

      {/* Individual Student Voice Selection & Preview */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
              AI Student Voice Configuration
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Assign and preview distinct browser/OS voices used consistently across live conversations, automatic replies, and message replays.
            </p>
          </div>

          <button
            type="button"
            onClick={resetEnglishVoices}
            title="Reset voices to Auto"
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Auto
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600 dark:text-slate-400">
          <span>Detected voices: <strong className="text-slate-900 dark:text-slate-100">{inventory.total}</strong></span>
          <span>English voices: <strong className="text-slate-900 dark:text-slate-100">{inventory.englishCount}</strong></span>
          <span>English male: <strong className="text-slate-900 dark:text-slate-100">{inventory.englishMaleCount}</strong></span>
          <span>English female: <strong className="text-slate-900 dark:text-slate-100">{inventory.englishFemaleCount}</strong></span>
        </div>

        {activeLimitation && (
          <div className="px-3.5 py-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-900/60 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{activeLimitation}</span>
          </div>
        )}

        <div className="space-y-3">
          {DEFAULT_STUDENTS.map((st) => {
            const assigned = assignments[st.id];
            const desired = DESIRED_GENDER[st.id] || 'male';
            const matchingVoices = classifiedVoices.filter(
              (cv) => cv.isEnglish && cv.gender === desired
            );
            const otherVoices = classifiedVoices.filter((cv) => !matchingVoices.includes(cv));
            const selectedUri = currentLangPrefs[st.id] || '';
            const sample = getStudentVoicePreviewText(st.id);

            return (
              <div
                key={st.id}
                className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <img
                      src={st.avatarUrl}
                      alt={st.name}
                      referrerPolicy="no-referrer"
                      className="w-10 h-10 rounded-lg object-cover shrink-0 bg-slate-200 dark:bg-slate-800"
                    />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {st.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {VOICE_ROLE_LABEL[st.id]}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handlePreview(st.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors ${
                      playingId === st.id
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {playingId === st.id ? (
                      <>
                        <Square className="w-3 h-3 fill-current" /> Stop
                      </>
                    ) : (
                      <>
                        <Volume2 className="w-3.5 h-3.5" /> Preview Voice
                      </>
                    )}
                  </button>
                </div>

                <div className="grid sm:grid-cols-12 gap-3 items-center">
                  <div className="sm:col-span-7">
                    <select
                      value={selectedUri}
                      onChange={(e) => setStudentVoicePref(st.id, e.target.value)}
                      aria-label={`Select English voice for ${st.name}`}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="">
                        Auto (Recommended — {assigned?.voiceName || 'Default'})
                      </option>
                      {matchingVoices.length > 0 && (
                        <optgroup label={`Matching ${desired} English voices`}>
                          {matchingVoices.map((cv) => (
                            <option key={cv.voice.voiceURI} value={cv.voice.voiceURI}>
                              {cv.voice.name} ({cv.voice.lang} · {cv.gender})
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {otherVoices.length > 0 && (
                        <optgroup label="All Other Installed Voices">
                          {otherVoices.map((cv) => (
                            <option key={cv.voice.voiceURI} value={cv.voice.voiceURI}>
                              {cv.voice.name} ({cv.voice.lang} · {cv.gender})
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </div>

                  <div className="sm:col-span-5 text-[11px] text-slate-500 dark:text-slate-400">
                    Active: <strong className="text-slate-800 dark:text-slate-200">{assigned?.voiceName}</strong>{' '}
                    ({assigned?.voiceLang}, {assigned?.gender})
                    {assigned?.warning && (
                      <div className="text-amber-700 dark:text-amber-400 mt-0.5">{assigned.warning}</div>
                    )}
                  </div>
                </div>

                <div className="text-[11px] text-slate-500 dark:text-slate-400 italic">
                  Sample: "{sample}"
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
          AI Context & Consent Controls
        </h3>

        <label className="flex items-start gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={settings.consentWorkspaceContext}
            onChange={(e) => patch({ consentWorkspaceContext: e.target.checked })}
            className="mt-1 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
          />
          <div>
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
              Share whiteboard snapshots, Python code, and slide notes with Gemini
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Lets AI students ask contextual questions about what you draw or execute. You can toggle this off anytime during a session.
            </div>
          </div>
        </label>

        <label className="flex items-start gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={settings.consentCameraFraming}
            onChange={(e) => patch({ consentCameraFraming: e.target.checked })}
            className="mt-1 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
          />
          <div>
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
              Enable optional observable camera framing check
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Only evaluates visible framing, lighting, and visibility when you explicitly click "Check framing". Never infers personality, confidence, intelligence, or emotions.
            </div>
          </div>
        </label>
      </section>

      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
        <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
          Local Storage Data
        </h3>
        <p className="text-xs text-slate-600 dark:text-slate-400">
          Sessions, reports, and qualification progress persist locally in your browser so judges can test immediately without mandatory account registration.
        </p>
        <button
          type="button"
          onClick={onResetAllData}
          className="px-4 py-2 rounded-lg border border-red-200 dark:border-red-900 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-medium inline-flex items-center gap-1.5"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Clear All Saved Sessions & Progress
        </button>
      </section>
    </div>
  );
};

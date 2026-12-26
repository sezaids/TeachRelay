import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Camera,
  CameraOff,
  MonitorUp,
  Send,
  Hand,
  Square,
  PenTool,
  Code2,
  FileText,
  Radio,
  Loader2,
  Eye,
  Upload,
  CheckCircle2,
  AlertCircle,
  Volume2,
  VolumeX,
  Pencil,
  Check,
  X,
  Sparkles,
} from 'lucide-react';
import {
  AIStudentProfile,
  AppSettings,
  CameraObservation,
  DEFAULT_STUDENTS,
  EvaluationReport,
  formatTimeMMSS,
  PREDEFINED_TOPICS,
  SessionConfig,
  StudentReaction,
  TeachingSessionRecord,
  TranscriptMessage,
} from '../types';
import { WhiteboardCanvas, WhiteboardHandle } from './WhiteboardCanvas';
import { PythonSandbox } from './PythonSandbox';
import {
  computeAdaptivePauseDelayMs,
  detectConfidentStudentTargets,
  endsWithIncompletePhrase,
  evaluateTeacherTriggerDecision,
  getBrowserVoices,
  getStudentVoicePreviewText,
  getVoiceInventorySummary,
  isInterruptCue,
  isLikelyEchoOfAiSpeech,
  isLowValueFiller,
  LIVE_VOICE_ENABLED,
  MIC_STT_ENABLED,
  normalizeEnglishSpeechTranscript,
  normalizeTranscriptForDedup,
  resolveAllStudentVoices,
  selectBestSpeechAlternative,
  STT_ENGLISH_LOCALES,
  STUDENT_TTS_ENABLED,
} from '../voiceEngine';
import {
  downsampleFloat32ToInt16,
  encodeInt16ChunksToWavBase64,
  extractCodeContextHints,
  STT_RECOMMENDED_CLOUD_LOCALE,
} from '../sttShared';

interface AIClassroomViewProps {
  config: SessionConfig;
  settings: AppSettings;
  onSessionComplete: (record: TeachingSessionRecord) => void;
  onExit: () => void;
}

type WorkspaceTool = 'whiteboard' | 'code' | 'slides' | 'screen';

const REACTION_LABELS: Record<StudentReaction, string> = {
  listening: 'Listening',
  confused: 'Needs clarity',
  curious: 'Curious',
  understood: 'Got it',
  mistake: 'Has a question',
  volunteering: 'Wants to answer',
  aha: 'Understood!',
};

function pcmFloatToBase64(float32: Float32Array): string {
  const buffer = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export const AIClassroomView: React.FC<AIClassroomViewProps> = ({
  config,
  settings,
  onSessionComplete,
  onExit,
}) => {
  const starterCode =
    PREDEFINED_TOPICS.find((t) => t.topic === config.topic)?.starterCode ||
    `# Teaching Example: ${config.topic}\ndef explain_concept():\n    print("Hello from TeachRelay!")\n\nexplain_concept()\n`;

  const [students, setStudents] = useState<AIStudentProfile[]>(() =>
    DEFAULT_STUDENTS.slice(0, config.studentCount).map((s) => ({ ...s }))
  );
  const [transcript, setTranscript] = useState<TranscriptMessage[]>(() => [
    {
      id: `sys_start_${Date.now()}`,
      speakerId: 'system',
      speakerName: 'Classroom',
      speakerRole: 'system',
      text: `Session started for "${config.topic}" (${config.difficulty}). ${
        MIC_STT_ENABLED && config.micEnabled
          ? 'Microphone Mode is starting — speak naturally in English or switch to Text Mode anytime.'
          : 'Explain a concept, ask a question, or address Zahid, Sara, or Ahmed using Text Mode or Microphone Mode.'
      }`,
      timestampMs: Date.now(),
      elapsedSeconds: 0,
      timestampLabel: '00:00',
    },
  ]);

  const [remainingSeconds, setRemainingSeconds] = useState(config.durationMinutes * 60);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [activeTool, setActiveTool] = useState<WorkspaceTool>('whiteboard');
  const [code, setCode] = useState(starterCode);
  const [codeOutput, setCodeOutput] = useState('');
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfName, setPdfName] = useState<string | null>(null);
  const [pdfNote, setPdfNote] = useState('');

  const [teacherInput, setTeacherInput] = useState('');
  const [sending, setSending] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [teacherTip, setTeacherTip] = useState<string | null>(null);
  const [shareContext, setShareContext] = useState(settings.consentWorkspaceContext);
  const [shareCameraFraming, setShareCameraFraming] = useState(settings.consentCameraFraming);
  const [cameraObservation, setCameraObservation] = useState<CameraObservation | null>(null);
  const [evaluating, setEvaluating] = useState(false);

  // Media streams
  const [cameraOn, setCameraOn] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [screenOn, setScreenOn] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const screenRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const cameraPendingRef = useRef(false);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const whiteboardRef = useRef<WhiteboardHandle | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  // Student Voice Playback (automatic AFTER full text generation; Gemini Live API stays disabled)
  const [voiceOutputEnabled, setVoiceOutputEnabled] = useState(STUDENT_TTS_ENABLED);
  const [activeSpeakerId, setActiveSpeakerId] = useState<string | null>(null);
  const [loadingVoiceId, setLoadingVoiceId] = useState<string | null>(null);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const scheduledSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const nextPlayTimeRef = useRef(0);
  const isAiSpeakingRef = useRef(false);
  const activeSpokenTextRef = useRef('');
  const echoGuardUntilRef = useRef(0);
  const requestInFlightRef = useRef(false);
  const speakAbortRef = useRef<AbortController | null>(null);
  const speechQueueRef = useRef<Array<{ studentId: string; text: string; seqId: number; forcePlay?: boolean }>>([]);
  const isPlayingQueueRef = useRef(false);
  const speechItemSeqRef = useRef(0);
  const onPcmQueueEmptyRef = useRef<(() => void) | null>(null);
  const ttsWatchdogRef = useRef<number | null>(null);
  const ttsKeepaliveRef = useRef<number | null>(null);
  const ttsStartDelayRef = useRef<number | null>(null);
  const sttErrorRetryCountRef = useRef(0);
  const voiceEnabledRef = useRef(STUDENT_TTS_ENABLED);
  voiceEnabledRef.current = STUDENT_TTS_ENABLED && voiceOutputEnabled;

  // Live Bidirectional Voice & Connection Status (gemini-4-live persistent session)
  type ConnectionBadge =
    | 'disconnected'
    | 'connected'
    | 'listening'
    | 'student_speaking'
    | 'reconnecting'
    | 'rate_limited'
    | 'quota_exhausted';

  const [liveStatus, setLiveStatus] = useState<'off' | 'connecting' | 'active' | 'error'>('off');
  const [connectionBadge, setConnectionBadge] = useState<ConnectionBadge>('disconnected');
  const [connectionDetail, setConnectionDetail] = useState<string>('Text mode ready');
  const [voiceMode, setVoiceMode] = useState<'native_live' | 'distinct_voices'>('distinct_voices');
  const [voiceLimitationNote, setVoiceLimitationNote] = useState<string | null>(null);
  const [liveCaption, setLiveCaption] = useState('');
  const liveWsRef = useRef<WebSocket | null>(null);
  const liveSessionActiveRef = useRef(false);
  const liveQuotaExhaustedRef = useRef(false);
  const voiceModeRef = useRef<'native_live' | 'distinct_voices'>('distinct_voices');
  voiceModeRef.current = voiceMode;
  const activeLiveSpeakerRef = useRef<string>('zahid');
  const lockedTargetStudentIdRef = useRef<string | null>(null);
  const sttLocaleIdxRef = useRef<number>(0);
  const availableVoicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const bargeInFramesRef = useRef(0);
  const liveTeacherBufRef = useRef('');
  const liveStudentBufRef = useRef('');
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const manualLiveStopRef = useRef(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const speechRecRef = useRef<any>(null);

  // Utterance buffering & pause detection refs (avoid stale closures)
  const pendingUtteranceRef = useRef('');
  const pauseTimerRef = useRef<number | null>(null);
  const lastQuestionStudentIdRef = useRef<string | null>(null);
  const turnAbortRef = useRef<AbortController | null>(null);
  const turnSeqRef = useRef(0);
  const lastLatencyRef = useRef<number | null>(null);

  // Switchable Interaction Mode: Text Mode vs. Microphone Mode (STT -> decoupled transcript + AI replies)
  type InteractionMode = 'text' | 'mic';
  type MicStatus = 'muted' | 'listening' | 'processing' | 'unavailable';
  type SttEngineKey = 'cloud-speech-v2' | 'gemini-transcribe' | 'browser-stt';
  const [interactionMode, setInteractionMode] = useState<InteractionMode>(() =>
    MIC_STT_ENABLED && config.micEnabled ? 'mic' : 'text'
  );
  const [micStatus, setMicStatus] = useState<MicStatus>(() =>
    MIC_STT_ENABLED && config.micEnabled ? 'muted' : 'muted'
  );
  const [micErrorDetail, setMicErrorDetail] = useState<string | null>(null);
  const [sttBufferPreview, setSttBufferPreview] = useState<string>('');
  const [sttEngineStatus, setSttEngineStatus] = useState<{
    primaryEngine: SttEngineKey;
    activeEngine: SttEngineKey;
    fallbackActive: boolean;
    fallbackReason: string | null;
    fallbackCount: number;
    lastLatencyMs: number | null;
  }>({
    primaryEngine: 'gemini-transcribe',
    activeEngine: 'gemini-transcribe',
    fallbackActive: false,
    fallbackReason: null,
    fallbackCount: 0,
    lastLatencyMs: null,
  });
  const [pendingLectureCount, setPendingLectureCount] = useState(0);
  const [aiTriggerNote, setAiTriggerNote] = useState<string | null>(null);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');

  const interactionModeRef = useRef<InteractionMode>(interactionMode);
  interactionModeRef.current = interactionMode;
  const micMutedRef = useRef<boolean>(false);
  const sttRecRef = useRef<any>(null);
  const sttStreamRef = useRef<MediaStream | null>(null);
  const sttPauseTimerRef = useRef<number | null>(null);
  const sttVadTimerRef = useRef<number | null>(null);
  const aiTriggerTimerRef = useRef<number | null>(null);
  const sttFinalBufRef = useRef<string>('');
  const sttActiveInterimRef = useRef<string>('');
  const lastSubmittedNormRef = useRef<string>('');
  const lastSubmittedAtRef = useRef<number>(0);
  const sttRetryCountRef = useRef<number>(0);
  const sttRetryTimerRef = useRef<number | null>(null);
  const sttManualStopRef = useRef<boolean>(false);
  const sttPrimaryEngineRef = useRef<SttEngineKey>('gemini-transcribe');
  const sttAudioCaptureActiveRef = useRef<boolean>(false);
  const sttWsRef = useRef<WebSocket | null>(null);
  const sttCloudStreamActiveRef = useRef<boolean>(false);
  const sttAudioCtxRef = useRef<AudioContext | null>(null);
  const sttProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const sttPreRollRef = useRef<Int16Array[]>([]);
  const sttUttChunksRef = useRef<Int16Array[]>([]);
  const sttUttSamplesRef = useRef<number>(0);
  const sttSpeechActiveRef = useRef<boolean>(false);
  const sttLastSpeechMsRef = useRef<number>(0);
  const sttNoiseFloorRef = useRef<number>(0.012);
  const sttTransInFlightRef = useRef<boolean>(false);
  const sttAbortCtrlRef = useRef<AbortController | null>(null);
  const sttUtteranceSeqRef = useRef<number>(0);
  const sttCurrentUtteranceIdRef = useRef<string | null>(null);
  const sttSubmittedIdsRef = useRef<Set<string>>(new Set());
  const sttSegmentQueueRef = useRef<
    Array<{ utteranceId: string; chunks: Int16Array[]; browserDraft: string }>
  >([]);
  const pendingLectureIdsRef = useRef<string[]>([]);
  const isMountedRef = useRef<boolean>(true);

  // Live state mirror refs for callbacks
  const elapsedRef = useRef(0);
  elapsedRef.current = elapsedSeconds;
  const studentsRef = useRef(students);
  studentsRef.current = students;
  const transcriptRef = useRef(transcript);
  transcriptRef.current = transcript;
  const codeRef = useRef(code);
  codeRef.current = code;
  const codeOutputRef = useRef(codeOutput);
  codeOutputRef.current = codeOutput;
  const shareContextRef = useRef(shareContext);
  shareContextRef.current = shareContext;
  const activeToolRef = useRef(activeTool);
  activeToolRef.current = activeTool;
  const pdfNoteRef = useRef(pdfNote);
  pdfNoteRef.current = pdfNote;
  const pdfNameRef = useRef(pdfName);
  pdfNameRef.current = pdfName;

  // Preload browser voices whenever student audio playback is enabled
  useEffect(() => {
    if (!STUDENT_TTS_ENABLED) {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
        } catch {}
      }
      setVoiceLimitationNote(null);
      return;
    }
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const syncVoices = () => {
      const list = getBrowserVoices();
      if (list.length > 0) {
        availableVoicesRef.current = list;
        const summary = getVoiceInventorySummary(list);
        setVoiceLimitationNote(summary.limitationEnglish);
      }
    };
    syncVoices();
    window.speechSynthesis.addEventListener('voiceschanged', syncVoices);
    const t = window.setTimeout(syncVoices, 500);
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', syncVoices);
      window.clearTimeout(t);
    };
  }, [settings.voicePreferences]);

  // Countdown timer
  useEffect(() => {
    const id = window.setInterval(() => {
      setElapsedSeconds((e) => e + 1);
      setRemainingSeconds((r) => (r > 0 ? r - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcript]);

  // Honor initial preferences gently if requested (STT only — never Gemini Live Voice)
  useEffect(() => {
    isMountedRef.current = true;
    if (config.cameraEnabled) toggleCamera();
    // Always ensure dormant Gemini Live WS / audio playback resources stay closed
    stopStudentAudio();
    stopLiveVoice();
    // Check STT capability (Cloud Speech V2 -> Gemini Audio Transcription -> Browser STT)
    fetch('/api/stt/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!isMountedRef.current || !data?.primaryEngine) return;
        const primary = data.primaryEngine as SttEngineKey;
        sttPrimaryEngineRef.current = primary;
        setSttEngineStatus((prev) => ({
          ...prev,
          primaryEngine: primary,
          activeEngine: primary,
          fallbackActive: primary === 'browser-stt',
          fallbackReason:
            primary === 'browser-stt'
              ? 'Server transcription unavailable; using Browser STT'
              : null,
        }));
      })
      .catch(() => {
        if (!isMountedRef.current) return;
        sttPrimaryEngineRef.current = 'gemini-transcribe';
      });

    if (MIC_STT_ENABLED && config.micEnabled) {
      startMicStt();
    }
    return () => {
      isMountedRef.current = false;
      turnAbortRef.current?.abort();
      if (pauseTimerRef.current) window.clearTimeout(pauseTimerRef.current);
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (aiTriggerTimerRef.current) window.clearTimeout(aiTriggerTimerRef.current);
      stopMicStt(true);
      stopStudentAudio();
      stopCamera();
      stopScreenShare();
      stopLiveVoice();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Attach active MediaStream whenever the conditionally-rendered camera <video> mounts
  useEffect(() => {
    const el = videoRef.current;
    const stream = cameraStreamRef.current;
    if (cameraOn && el && stream) {
      if (el.srcObject !== stream) {
        el.srcObject = stream;
      }
      el.muted = true;
      el.playsInline = true;
      el.play().catch(() => {});
    }
  }, [cameraOn]);

  // Attach active display stream whenever the Screen tab <video> mounts
  useEffect(() => {
    const el = screenRef.current;
    const stream = screenStreamRef.current;
    if (screenOn && el && stream) {
      if (el.srcObject !== stream) {
        el.srcObject = stream;
      }
      el.playsInline = true;
      el.play().catch(() => {});
    }
  }, [screenOn, activeTool]);

  const stopCamera = () => {
    cameraPendingRef.current = false;
    cameraStreamRef.current?.getTracks().forEach((t) => t.stop());
    cameraStreamRef.current = null;
    if (videoRef.current) {
      try {
        videoRef.current.pause();
      } catch {}
      videoRef.current.srcObject = null;
    }
    setCameraOn(false);
  };

  const toggleCamera = async () => {
    if (cameraOn) {
      stopCamera();
      return;
    }
    if (cameraPendingRef.current) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setErrorBanner('Camera access is unavailable in this browser or context.');
      return;
    }
    cameraPendingRef.current = true;
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
      } catch (constraintErr: any) {
        if (
          constraintErr?.name === 'OverconstrainedError' ||
          constraintErr?.name === 'ConstraintNotSatisfiedError'
        ) {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } else {
          throw constraintErr;
        }
      }

      if (!isMountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      // Release any previous camera tracks cleanly before attaching the new stream
      cameraStreamRef.current?.getTracks().forEach((t) => t.stop());
      cameraStreamRef.current = stream;

      const videoTrack = stream.getVideoTracks()[0];
      videoTrack?.addEventListener('ended', () => {
        if (!isMountedRef.current) return;
        stopCamera();
        setErrorBanner('Camera feed stopped or was disconnected.');
      });

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.muted = true;
        videoRef.current.playsInline = true;
        videoRef.current.play().catch(() => {});
      }
      setCameraOn(true);
      setErrorBanner(null);
    } catch (err: any) {
      const name = String(err?.name || '');
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setErrorBanner('Camera permission was denied. Allow camera access in your browser settings and try again.');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setErrorBanner('No camera device was detected. Connect a webcam and try again.');
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        setErrorBanner('Camera is currently in use by another app or tab. Close other video apps and try again.');
      } else {
        setErrorBanner('Could not start the camera preview due to a hardware or browser error.');
      }
    } finally {
      cameraPendingRef.current = false;
    }
  };

  const stopScreenShare = () => {
    screenStreamRef.current?.getTracks().forEach((t) => t.stop());
    screenStreamRef.current = null;
    if (screenRef.current) {
      try {
        screenRef.current.pause();
      } catch {}
      screenRef.current.srcObject = null;
    }
    setScreenOn(false);
  };

  const toggleScreenShare = async () => {
    if (screenOn) {
      stopScreenShare();
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      setErrorBanner('Screen sharing is not supported by this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      if (!isMountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      screenStreamRef.current = stream;
      setActiveTool('screen');
      setScreenOn(true);
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (!isMountedRef.current) return;
        stopScreenShare();
      });
    } catch {
      setErrorBanner('Screen sharing was cancelled or is not supported by this browser.');
    }
  };

  const getOutputAudioCtx = () => {
    if (!outputAudioCtxRef.current || outputAudioCtxRef.current.state === 'closed') {
      outputAudioCtxRef.current = new AudioContext({ sampleRate: 24000 });
    }
    if (outputAudioCtxRef.current.state === 'suspended') {
      outputAudioCtxRef.current.resume().catch(() => {});
    }
    return outputAudioCtxRef.current;
  };

  const clearTtsTimers = () => {
    if (ttsWatchdogRef.current) {
      window.clearTimeout(ttsWatchdogRef.current);
      ttsWatchdogRef.current = null;
    }
    if (ttsKeepaliveRef.current) {
      window.clearInterval(ttsKeepaliveRef.current);
      ttsKeepaliveRef.current = null;
    }
    if (ttsStartDelayRef.current) {
      window.clearTimeout(ttsStartDelayRef.current);
      ttsStartDelayRef.current = null;
    }
  };

  const stopStudentAudio = () => {
    speechItemSeqRef.current += 1;
    speechQueueRef.current = [];
    isPlayingQueueRef.current = false;
    onPcmQueueEmptyRef.current = null;
    clearTtsTimers();
    speakAbortRef.current?.abort();
    speakAbortRef.current = null;
    if (activeAudioRef.current) {
      try {
        activeAudioRef.current.pause();
        activeAudioRef.current.src = '';
      } catch {}
      activeAudioRef.current = null;
    }
    for (const node of scheduledSourcesRef.current) {
      try {
        node.stop();
        node.disconnect();
      } catch {}
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
    scheduledSourcesRef.current = [];
    nextPlayTimeRef.current = 0;
    if (isAiSpeakingRef.current) {
      echoGuardUntilRef.current = Date.now() + 260;
    }
    isAiSpeakingRef.current = false;
    activeSpokenTextRef.current = '';
    setActiveSpeakerId(null);
    setLoadingVoiceId(null);
  };

  // Resolves each student's voice strictly using the shared voiceEngine + Settings preferences
  const resolveDistinctStudentVoice = (studentId: string) => {
    const allVoices =
      availableVoicesRef.current.length > 0 ? availableVoicesRef.current : getBrowserVoices();
    const assignments = resolveAllStudentVoices(allVoices, 'English', settings.voicePreferences);
    return assignments[studentId.toLowerCase()] || assignments.zahid;
  };

  // Distinct English browser speech playback.
  // Never truncates or shortens the displayed message; speaks the complete response verbatim.
  const speakWithBrowserFallback = (
    studentId: string,
    rawText: string,
    itemSeq: number,
    onDone?: () => void,
    forcePlay = false
  ) => {
    if (!STUDENT_TTS_ENABLED || (!forcePlay && !voiceEnabledRef.current) || itemSeq !== speechItemSeqRef.current) {
      onDone?.();
      return;
    }
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setVoiceLimitationNote('Speech synthesis is unavailable in this browser.');
      setLoadingVoiceId(null);
      setActiveSpeakerId(null);
      isAiSpeakingRef.current = false;
      activeSpokenTextRef.current = '';
      onDone?.();
      return;
    }
    const cleanText = stripIntro(rawText);
    if (!cleanText) {
      onDone?.();
      return;
    }

    const assigned = resolveDistinctStudentVoice(studentId);
    if (!assigned?.voice) {
      setVoiceLimitationNote(assigned?.warning || 'No compatible English browser voice found.');
      setLoadingVoiceId(null);
      setActiveSpeakerId(null);
      isAiSpeakingRef.current = false;
      activeSpokenTextRef.current = '';
      onDone?.();
      return;
    }

    if (assigned?.warning) {
      setVoiceLimitationNote(assigned.warning);
    }

    try {
      clearTtsTimers();
      window.speechSynthesis.cancel();
      const spokenText = cleanText;

      isAiSpeakingRef.current = true;
      activeSpokenTextRef.current = cleanText;
      setLoadingVoiceId(null);
      setActiveSpeakerId(studentId.toLowerCase());

      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        clearTtsTimers();
        if (itemSeq === speechItemSeqRef.current) {
          isAiSpeakingRef.current = false;
          activeSpokenTextRef.current = '';
          echoGuardUntilRef.current = Date.now() + 250;
          setActiveSpeakerId(null);
          if (liveSessionActiveRef.current) setConnectionBadge('listening');
          onDone?.();
        }
      };

      // Small 25ms gap after speechSynthesis.cancel() prevents Chrome from dropping the new utterance's events
      ttsStartDelayRef.current = window.setTimeout(() => {
        if (itemSeq !== speechItemSeqRef.current) {
          settle();
          return;
        }
        try {
          const utter = new SpeechSynthesisUtterance(spokenText);
          utter.lang = assigned.voice?.lang || 'en-US';
          if (assigned.voice) utter.voice = assigned.voice;
          utter.pitch = assigned.pitch ?? 1.0;
          utter.rate = assigned.rate ?? 1.0;
          utter.onend = settle;
          utter.onerror = settle;

          // Chrome keepalive prevents speechSynthesis from pausing mid-sentence on longer explanations
          ttsKeepaliveRef.current = window.setInterval(() => {
            if (itemSeq !== speechItemSeqRef.current) {
              clearTtsTimers();
              return;
            }
            try {
              if (window.speechSynthesis.paused) {
                window.speechSynthesis.resume();
              }
            } catch {}
          }, 4000);

          // Watchdog guarantees queue cannot deadlock if a browser drops onend
          ttsWatchdogRef.current = window.setTimeout(
            settle,
            Math.max(12000, spokenText.length * 160)
          );

          window.speechSynthesis.speak(utter);
        } catch {
          settle();
        }
      }, 25);
    } catch {
      clearTtsTimers();
      setLoadingVoiceId(null);
      setActiveSpeakerId(null);
      isAiSpeakingRef.current = false;
      activeSpokenTextRef.current = '';
      onDone?.();
    }
  };

  // Schedules a raw 24kHz mono 16-bit little-endian PCM chunk for gapless playback
  const enqueuePcmChunk = (base64Data: string, studentId: string, itemSeq: number) => {
    if (!STUDENT_TTS_ENABLED || !voiceEnabledRef.current || itemSeq !== speechItemSeqRef.current) return;
    try {
      const ctx = getOutputAudioCtx();
      const binary = atob(base64Data);
      const byteLen = binary.length - (binary.length % 2);
      if (byteLen <= 0) return;
      const bytes = new Uint8Array(byteLen);
      for (let i = 0; i < byteLen; i++) bytes[i] = binary.charCodeAt(i);
      const int16 = new Int16Array(bytes.buffer);
      const float32 = new Float32Array(int16.length);
      for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 0x8000;

      const audioBuffer = ctx.createBuffer(1, float32.length, 24000);
      audioBuffer.copyToChannel(float32, 0);

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);

      const now = ctx.currentTime;
      const startAt = Math.max(now + 0.02, nextPlayTimeRef.current);
      source.start(startAt);
      nextPlayTimeRef.current = startAt + audioBuffer.duration;
      isAiSpeakingRef.current = true;
      setLoadingVoiceId(null);
      setActiveSpeakerId(studentId);
      scheduledSourcesRef.current.push(source);

      source.onended = () => {
        scheduledSourcesRef.current = scheduledSourcesRef.current.filter((n) => n !== source);
        if (scheduledSourcesRef.current.length === 0 && itemSeq === speechItemSeqRef.current) {
          isAiSpeakingRef.current = false;
          activeSpokenTextRef.current = '';
          echoGuardUntilRef.current = Date.now() + 260;
          setActiveSpeakerId(null);
          if (liveSessionActiveRef.current) {
            setConnectionBadge('listening');
          }
          const cb = onPcmQueueEmptyRef.current;
          if (cb) {
            onPcmQueueEmptyRef.current = null;
            cb();
          }
        }
      };
    } catch {}
  };

  const stripIntro = (msg: string) =>
    String(msg || '')
      .replace(/^\s*(?:\[?(?:zahid|sara|ahmed|ahmad)\]?\s*(?:here|speaking)?\s*[-:—–,]\s*)/i, '')
      .replace(/^\s*(?:hi|hello|hey|excuse me)?\s*,?\s*(?:this is|i am|i'm|it's)\s+(?:zahid|sara|ahmed|ahmad)\s*[.,!:-—–]\s*/i, '')
      .trim();

  // Detects ALL explicitly addressed students in order mentioned (including spoken variants)
  const detectAllAddressedStudents = (text: string): string[] => {
    const input = String(text || '');
    if (!input.trim()) return [];
    const active = studentsRef.current;
    const checks: Array<{ id: string; re: RegExp }> = [
      { id: 'zahid', re: /\b(?:zahid|zaid|zahed|zahad|zaheed|jahid|zayed|sahid)\b/i },
      { id: 'sara', re: /\b(?:sara|sarah|saara|sahra|saraah)\b/i },
      { id: 'ahmed', re: /\b(?:ahmed|ahmad|ehmed|ehmad|ahmet|amed|ahmid)\b/i },
    ];
    const hits: Array<{ name: string; idx: number }> = [];
    for (const c of checks) {
      const found = active.find((s) => s.id.toLowerCase() === c.id);
      if (!found) continue;
      const m = c.re.exec(input);
      if (m) hits.push({ name: found.name, idx: m.index });
    }
    hits.sort((a, b) => a.idx - b.idx);
    return hits.map((h) => h.name);
  };

  // Detects the earliest explicitly addressed student
  const detectAddressedStudent = (text: string): string | undefined => detectAllAddressedStudents(text)[0];

  const isWholeClassPrompt = (text: string): boolean =>
    /\b(?:class|everyone|everybody|anyone|anybody|all of you|who knows|who can|any questions)\b/i.test(
      String(text || '')
    );

  // Validates any incoming studentId strictly against lockedTargetStudentIdRef
  const validateSpeakerId = (candidateId: string): string => {
    const locked = lockedTargetStudentIdRef.current;
    const active = studentsRef.current;
    if (locked && active.some((s) => s.id.toLowerCase() === locked)) {
      return locked;
    }
    const clean = String(candidateId || '').toLowerCase();
    return active.find((s) => s.id.toLowerCase() === clean)?.id || active[0]?.id || 'zahid';
  };

  // Plays queued student speech items strictly one at a time, preserving exact displayed text
  // with zero network wait and strict Urdu/English voice safety (no Gemini Live API or quota waste).
  const playNextQueuedStudentSpeech = () => {
    if (isPlayingQueueRef.current) return;
    const next = speechQueueRef.current.shift();
    if (!next) {
      if (interactionModeRef.current === 'mic' && !micMutedRef.current && sttRecRef.current) {
        setMicStatus(requestInFlightRef.current ? 'processing' : 'listening');
      }
      return;
    }
    if (!STUDENT_TTS_ENABLED || (!next.forcePlay && !voiceEnabledRef.current)) {
      speechQueueRef.current = [];
      return;
    }
    if (!next.forcePlay && next.seqId !== turnSeqRef.current) {
      playNextQueuedStudentSpeech();
      return;
    }

    isPlayingQueueRef.current = true;
    const itemSeq = ++speechItemSeqRef.current;
    const cleanText = stripIntro(next.text);
    const finishItem = () => {
      if (itemSeq !== speechItemSeqRef.current) return;
      isPlayingQueueRef.current = false;
      activeSpokenTextRef.current = '';
      playNextQueuedStudentSpeech();
    };

    if (!cleanText) {
      finishItem();
      return;
    }

    speakWithBrowserFallback(next.studentId, cleanText, itemSeq, finishItem, Boolean(next.forcePlay));
  };

  const enqueueStudentResponses = (
    items: Array<{ studentId: string; text: string }>,
    seqId: number
  ) => {
    if (!STUDENT_TTS_ENABLED || !voiceEnabledRef.current || items.length === 0) return;
    stopStudentAudio();
    speechQueueRef.current = items.map((it) => ({
      studentId: it.studentId,
      text: stripIntro(it.text),
      seqId,
      forcePlay: false,
    }));
    playNextQueuedStudentSpeech();
  };

  // Single-student replay (preserves exact displayed text, never truncates)
  const speakStudentLine = (studentId: string, rawText: string, forcePlay = false) => {
    if (!STUDENT_TTS_ENABLED) return;
    const cleanText = stripIntro(rawText);
    if (!cleanText) return;
    if (!forcePlay && !voiceEnabledRef.current) return;

    stopStudentAudio();
    const mySeq = turnSeqRef.current;
    speechQueueRef.current = [{ studentId, text: cleanText, seqId: mySeq, forcePlay }];
    playNextQueuedStudentSpeech();
  };

  const previewStudentVoice = (st: AIStudentProfile) => {
    const text = getStudentVoicePreviewText(st.id);
    speakStudentLine(st.id, text, true);
  };

  const sanitizeSpeechText = (raw: string): string => {
    return normalizeEnglishSpeechTranscript(raw);
  };

  const clearSttPauseTimer = () => {
    if (sttPauseTimerRef.current) {
      window.clearTimeout(sttPauseTimerRef.current);
      sttPauseTimerRef.current = null;
    }
  };

  const clearSttVadTimer = () => {
    if (sttVadTimerRef.current) {
      window.clearTimeout(sttVadTimerRef.current);
      sttVadTimerRef.current = null;
    }
  };

  const clearSttRetryTimer = () => {
    if (sttRetryTimerRef.current) {
      window.clearTimeout(sttRetryTimerRef.current);
      sttRetryTimerRef.current = null;
    }
  };

  const cancelPendingAiTriggerTimer = () => {
    if (aiTriggerTimerRef.current) {
      window.clearTimeout(aiTriggerTimerRef.current);
      aiTriggerTimerRef.current = null;
    }
  };

  const createUtteranceId = () => {
    sttUtteranceSeqRef.current += 1;
    return `utt_${Date.now()}_${sttUtteranceSeqRef.current}`;
  };

  const resetAudioUtteranceBuffers = () => {
    clearSttVadTimer();
    sttUttChunksRef.current = [];
    sttUttSamplesRef.current = 0;
    sttSpeechActiveRef.current = false;
    sttCurrentUtteranceIdRef.current = null;
  };

  const teardownAudioPipeline = () => {
    clearSttVadTimer();
    sttAudioCaptureActiveRef.current = false;
    sttCloudStreamActiveRef.current = false;
    sttSegmentQueueRef.current = [];
    sttAbortCtrlRef.current?.abort();
    sttAbortCtrlRef.current = null;
    if (sttWsRef.current) {
      try {
        if (sttWsRef.current.readyState === WebSocket.OPEN) {
          sttWsRef.current.send(JSON.stringify({ type: 'stop' }));
        }
        sttWsRef.current.close();
      } catch {}
      sttWsRef.current = null;
    }
    if (sttProcessorRef.current) {
      try {
        sttProcessorRef.current.onaudioprocess = null;
        sttProcessorRef.current.disconnect();
      } catch {}
      sttProcessorRef.current = null;
    }
    if (sttAudioCtxRef.current) {
      try {
        sttAudioCtxRef.current.close();
      } catch {}
      sttAudioCtxRef.current = null;
    }
    sttPreRollRef.current = [];
    resetAudioUtteranceBuffers();
  };

  const stopMicStt = (releaseStream = true) => {
    sttManualStopRef.current = true;
    clearSttPauseTimer();
    clearSttRetryTimer();
    cancelPendingAiTriggerTimer();
    teardownAudioPipeline();
    sttActiveInterimRef.current = '';
    if (sttRecRef.current) {
      try {
        sttRecRef.current.onresult = null;
        sttRecRef.current.onerror = null;
        sttRecRef.current.onend = null;
        sttRecRef.current.stop();
      } catch {}
      sttRecRef.current = null;
    }
    if (releaseStream && sttStreamRef.current) {
      sttStreamRef.current.getTracks().forEach((t) => t.stop());
      sttStreamRef.current = null;
    }
    setMicOn(false);
    setLiveCaption('');
    setSttBufferPreview('');
  };

  const discardSttBuffer = () => {
    clearSttPauseTimer();
    cancelPendingAiTriggerTimer();
    resetAudioUtteranceBuffers();
    sttFinalBufRef.current = '';
    sttActiveInterimRef.current = '';
    setSttBufferPreview('');
    setLiveCaption('');
  };

  /**
   * Commits ONE finalized utterance into the visible transcript (strictly deduplicated
   * by utteranceId) and SEPARATELY evaluates whether AI students should reply yet.
   * Normal declarative lecture statements finalize to transcript after ~1s silence
   * WITHOUT interrupting the teacher or triggering unnecessary AI replies.
   */
  const commitTeacherUtterance = (params: {
    text: string;
    utteranceId: string;
    engine: 'cloud-speech-v2' | 'gemini-transcribe' | 'browser-stt' | 'text';
    uncertain: boolean;
    inputSource: 'mic' | 'text';
    rawBeforeNormalize?: string;
    explicitAddressedIds?: string[];
  }) => {
    const clean = sanitizeSpeechText(params.text);
    const {
      utteranceId,
      engine,
      uncertain,
      inputSource,
      rawBeforeNormalize,
      explicitAddressedIds,
    } = params;

    setLiveCaption('');
    setSttBufferPreview('');

    if (!clean || clean.length < 2 || isLowValueFiller(clean)) {
      return;
    }

    if (sttSubmittedIdsRef.current.has(utteranceId)) {
      return;
    }

    const norm = normalizeTranscriptForDedup(clean);
    const now = Date.now();
    if (
      norm &&
      norm === lastSubmittedNormRef.current &&
      now - lastSubmittedAtRef.current < 3500
    ) {
      return;
    }

    sttSubmittedIdsRef.current.add(utteranceId);
    lastSubmittedNormRef.current = norm;
    lastSubmittedAtRef.current = now;

    // Flag weak phonetic guesses in uncertain transcripts so UI highlights & lets teacher verify
    const rawTargetCheck = rawBeforeNormalize
      ? detectConfidentStudentTargets(
          rawBeforeNormalize,
          studentsRef.current.map((s) => s.id),
          { allowWeakVariants: false }
        )
      : { uncertainName: false };
    const isTranscriptUncertain = uncertain || rawTargetCheck.uncertainName;

    const nowElapsed = elapsedRef.current;
    const teacherMsg: TranscriptMessage = {
      id: `t_${utteranceId}`,
      utteranceId,
      speakerId: 'teacher',
      speakerName: settings.teacherName || 'Teacher',
      speakerRole: 'teacher',
      text: clean,
      timestampMs: now,
      elapsedSeconds: nowElapsed,
      timestampLabel: formatTimeMMSS(nowElapsed),
      inputSource,
      transcriptionEngine: engine,
      uncertain: isTranscriptUncertain,
    };

    setTranscript((prev) => {
      const existingIdx = prev.findIndex((m) => m.utteranceId && m.utteranceId === utteranceId);
      const updated =
        existingIdx >= 0
          ? prev.map((m, idx) => (idx === existingIdx ? teacherMsg : m))
          : [...prev, teacherMsg];
      transcriptRef.current = updated;
      return updated;
    });

    pendingLectureIdsRef.current.push(teacherMsg.id);
    setPendingLectureCount(pendingLectureIdsRef.current.length);

    if (inputSource === 'text') {
      // Explicit typed messages trigger immediately using full accumulated context
      cancelPendingAiTriggerTimer();
      void flushAccumulatedLectureToStudents(isTranscriptUncertain, explicitAddressedIds);
      return;
    }

    // Microphone Mode: Wait briefly in case teacher continues right after the ~1s pause,
    // and only auto-trigger students if speech invites participation / asks a question /
    // addresses a confident student / states a clear mistake.
    cancelPendingAiTriggerTimer();
    const activeIds = studentsRef.current.map((s) => s.id);
    const decision = evaluateTeacherTriggerDecision(clean, activeIds, {
      isUncertainTranscript: isTranscriptUncertain,
    });

    if (!decision.shouldRespond) {
      setAiTriggerNote(
        `Lecture saved (${pendingLectureIdsRef.current.length}) — keep teaching or ask a question`
      );
      return;
    }

    setAiTriggerNote('Checking if you finished asking the class…');
    aiTriggerTimerRef.current = window.setTimeout(() => {
      aiTriggerTimerRef.current = null;
      if (!isMountedRef.current || sttManualStopRef.current || micMutedRef.current) return;
      // Do NOT interrupt if teacher started speaking again or audio transcription is still running!
      if (
        sttSpeechActiveRef.current ||
        sttTransInFlightRef.current ||
        sttSegmentQueueRef.current.length > 0 ||
        requestInFlightRef.current
      ) {
        setAiTriggerNote(null);
        return;
      }
      void flushAccumulatedLectureToStudents(isTranscriptUncertain, decision.addressedStudentIds);
    }, 950);
  };

  const flushAccumulatedLectureToStudents = async (
    uncertainTranscript = false,
    explicitAddressedIds?: string[]
  ) => {
    const idsToFlush = [...pendingLectureIdsRef.current];
    const matchingMsgs = transcriptRef.current.filter((m) => idsToFlush.includes(m.id));
    const combinedText = matchingMsgs.map((m) => m.text).join(' ').trim();
    if (!combinedText) return;

    pendingLectureIdsRef.current = [];
    setPendingLectureCount(0);
    setAiTriggerNote(null);

    await requestStudentResponseForTranscript(combinedText, {
      explicitAddressedIds,
      uncertainTranscript,
    });
  };

  // Strictly serialized WAV transcription queue:
  // Never fires duplicate fallback transcripts while an earlier utterance is still in-flight!
  const drainSttSegmentQueue = async () => {
    if (sttTransInFlightRef.current) return;
    const nextItem = sttSegmentQueueRef.current.shift();
    if (!nextItem) {
      if (
        isMountedRef.current &&
        !sttManualStopRef.current &&
        !micMutedRef.current &&
        !requestInFlightRef.current
      ) {
        setMicStatus('listening');
      }
      return;
    }

    sttTransInFlightRef.current = true;
    setMicStatus('processing');
    setLiveCaption(
      nextItem.browserDraft
        ? `Verifying: ${nextItem.browserDraft}`
        : 'Transcribing speech with server audio…'
    );

    const ctrl = new AbortController();
    sttAbortCtrlRef.current = ctrl;
    const timeoutId = window.setTimeout(() => ctrl.abort(), 10500);

    try {
      const audioBase64 = encodeInt16ChunksToWavBase64(nextItem.chunks, 16000);
      const codeHints = extractCodeContextHints(
        codeRef.current,
        pdfNoteRef.current,
        config.topic
      );
      const res = await fetch('/api/stt/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64,
          mimeType: 'audio/wav',
          topic: config.topic,
          studentNames: studentsRef.current.map((s) => s.name),
          codeHints,
          utteranceId: nextItem.utteranceId,
        }),
        signal: ctrl.signal,
      });

      if (!res.ok) {
        let errDetail = `Server STT HTTP ${res.status}`;
        try {
          const j = await res.json();
          if (j?.error) errDetail = String(j.error);
        } catch {}
        throw new Error(errDetail);
      }

      const data = await res.json();
      if (!isMountedRef.current || sttManualStopRef.current || micMutedRef.current) return;

      const latencyMs = typeof data?.latencyMs === 'number' ? data.latencyMs : null;
      setSttEngineStatus((prev) => ({
        ...prev,
        activeEngine: 'gemini-transcribe',
        fallbackActive: false,
        fallbackReason: null,
        lastLatencyMs: latencyMs ?? prev.lastLatencyMs,
      }));

      const serverText = String(data?.text || '').trim();
      if (serverText) {
        commitTeacherUtterance({
          text: serverText,
          utteranceId: nextItem.utteranceId,
          engine: 'gemini-transcribe',
          uncertain: Boolean(data?.uncertain),
          inputSource: 'mic',
          rawBeforeNormalize: serverText,
        });
      } else {
        setLiveCaption('');
      }
    } catch (err: any) {
      if (!isMountedRef.current || sttManualStopRef.current || micMutedRef.current) return;
      if (err?.name === 'AbortError' && sttManualStopRef.current) return;

      const reason = String(err?.message || 'Gemini Audio STT failed');
      setSttEngineStatus((prev) => ({
        ...prev,
        activeEngine: 'browser-stt',
        fallbackActive: true,
        fallbackReason: reason,
        fallbackCount: prev.fallbackCount + 1,
      }));

      // Explicit non-silent fallback to browser draft ONLY when server STT explicitly failed
      if (nextItem.browserDraft.trim()) {
        commitTeacherUtterance({
          text: nextItem.browserDraft,
          utteranceId: nextItem.utteranceId,
          engine: 'browser-stt',
          uncertain: true,
          inputSource: 'mic',
          rawBeforeNormalize: nextItem.browserDraft,
        });
      } else {
        setErrorBanner(
          `Speech server error (${reason}) and no browser speech draft was captured for that segment.`
        );
        setLiveCaption('');
      }
    } finally {
      window.clearTimeout(timeoutId);
      sttAbortCtrlRef.current = null;
      sttTransInFlightRef.current = false;
      if (sttSegmentQueueRef.current.length > 0 && isMountedRef.current && !sttManualStopRef.current) {
        void drainSttSegmentQueue();
      } else if (
        isMountedRef.current &&
        !sttManualStopRef.current &&
        !micMutedRef.current &&
        !requestInFlightRef.current
      ) {
        setMicStatus('listening');
      }
    }
  };

  const finalizePendingSttUtterance = (force = false) => {
    clearSttPauseTimer();
    clearSttVadTimer();

    // Active Web Audio pipeline -> package captured PCM + snapshot of browser interim and queue cleanly
    if (
      sttAudioCaptureActiveRef.current &&
      !sttCloudStreamActiveRef.current &&
      sttPrimaryEngineRef.current !== 'browser-stt'
    ) {
      if (sttUttChunksRef.current.length > 0 && sttUttSamplesRef.current >= 4800) {
        const uttId = sttCurrentUtteranceIdRef.current || createUtteranceId();
        const capturedChunks = sttUttChunksRef.current;
        const draftSnapshot = sanitizeSpeechText(
          `${sttFinalBufRef.current} ${sttActiveInterimRef.current}`
        );
        sttUttChunksRef.current = [];
        sttUttSamplesRef.current = 0;
        sttSpeechActiveRef.current = false;
        sttCurrentUtteranceIdRef.current = null;
        sttFinalBufRef.current = '';
        sttActiveInterimRef.current = '';
        setSttBufferPreview('');

        sttSegmentQueueRef.current.push({
          utteranceId: uttId,
          chunks: capturedChunks,
          browserDraft: draftSnapshot,
        });
        void drainSttSegmentQueue();
      } else if (force && sttUttChunksRef.current.length > 0) {
        resetAudioUtteranceBuffers();
        sttFinalBufRef.current = '';
        sttActiveInterimRef.current = '';
        setSttBufferPreview('');
        setLiveCaption('');
      }
      return;
    }

    // Cloud Speech V2 WS OR explicit Browser-only fallback mode
    const rawCombined = force
      ? `${sttFinalBufRef.current} ${sttActiveInterimRef.current}`
      : sttFinalBufRef.current || sttActiveInterimRef.current;
    const uttId = sttCurrentUtteranceIdRef.current || createUtteranceId();
    const isCloud = sttCloudStreamActiveRef.current;
    sttFinalBufRef.current = '';
    sttActiveInterimRef.current = '';
    setSttBufferPreview('');
    resetAudioUtteranceBuffers();

    commitTeacherUtterance({
      text: rawCombined,
      utteranceId: uttId,
      engine: isCloud ? 'cloud-speech-v2' : 'browser-stt',
      uncertain: !isCloud,
      inputSource: 'mic',
      rawBeforeNormalize: rawCombined,
    });
  };

  const flushSttUtterance = (force = false) => {
    clearSttPauseTimer();
    if (!force && sttActiveInterimRef.current.trim()) {
      return;
    }
    finalizePendingSttUtterance(force);
  };

  const scheduleVadSilenceCheck = () => {
    clearSttVadTimer();
    if (!sttSpeechActiveRef.current) return;
    const combinedPreview = sanitizeSpeechText(
      `${sttFinalBufRef.current} ${sttActiveInterimRef.current}`
    );
    const delay = combinedPreview
      ? computeAdaptivePauseDelayMs(combinedPreview)
      : 1000;

    sttVadTimerRef.current = window.setTimeout(() => {
      if (!isMountedRef.current || sttManualStopRef.current || micMutedRef.current) return;
      if (!sttSpeechActiveRef.current) return;
      const silentForMs = Date.now() - sttLastSpeechMsRef.current;
      if (silentForMs + 60 < delay) {
        scheduleVadSilenceCheck();
        return;
      }
      finalizePendingSttUtterance(true);
    }, delay);
  };

  const scheduleSttPauseFlush = (hasActiveInterim = false) => {
    // CRITICAL: When server Web Audio capture is running, Browser SpeechRecognition MUST NEVER
    // drive pause submission (only VAD finalizes audio segments), preventing duplicate turns!
    if (sttAudioCaptureActiveRef.current && sttPrimaryEngineRef.current !== 'browser-stt' && !sttCloudStreamActiveRef.current) {
      return;
    }
    clearSttPauseTimer();
    const combinedPreview = sanitizeSpeechText(
      `${sttFinalBufRef.current} ${sttActiveInterimRef.current}`
    );
    if (!combinedPreview) return;

    const baseDelay = computeAdaptivePauseDelayMs(combinedPreview);
    if (hasActiveInterim) {
      if (endsWithIncompletePhrase(combinedPreview)) {
        return;
      }
      const interimDelay = Math.max(1100, baseDelay + 150);
      sttPauseTimerRef.current = window.setTimeout(() => {
        if (!isMountedRef.current || sttManualStopRef.current || micMutedRef.current) return;
        flushSttUtterance(true);
      }, interimDelay);
      return;
    }

    sttPauseTimerRef.current = window.setTimeout(() => {
      if (!isMountedRef.current || sttManualStopRef.current || micMutedRef.current) return;
      if (sttActiveInterimRef.current.trim()) {
        scheduleSttPauseFlush(true);
        return;
      }
      flushSttUtterance(false);
    }, baseDelay);
  };

  const startWebAudioCapture = (stream: MediaStream) => {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return false;
      const ctx: AudioContext = new AudioCtx();
      sttAudioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      sttProcessorRef.current = processor;
      sttAudioCaptureActiveRef.current = true;

      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      // Connect Cloud Speech V2 streaming WS when verified available
      if (sttPrimaryEngineRef.current === 'cloud-speech-v2') {
        try {
          const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
          const ws = new WebSocket(`${proto}//${window.location.host}/ws/stt`);
          sttWsRef.current = ws;
          ws.onopen = () => {
            ws.send(
              JSON.stringify({
                type: 'start',
                languageCode: STT_RECOMMENDED_CLOUD_LOCALE,
              })
            );
          };
          ws.onmessage = (evt) => {
            if (!isMountedRef.current || sttManualStopRef.current || micMutedRef.current) return;
            try {
              const msg = JSON.parse(evt.data);
              if (msg.type === 'ready') {
                sttCloudStreamActiveRef.current = true;
                setSttEngineStatus((prev) => ({
                  ...prev,
                  activeEngine: 'cloud-speech-v2',
                  fallbackActive: false,
                  fallbackReason: null,
                }));
              } else if (msg.type === 'interim' && msg.text) {
                cancelPendingAiTriggerTimer();
                if (!sttCurrentUtteranceIdRef.current) {
                  sttCurrentUtteranceIdRef.current = createUtteranceId();
                }
                const clean = sanitizeSpeechText(msg.text);
                sttActiveInterimRef.current = clean;
                const combined = `${sttFinalBufRef.current} ${clean}`.trim();
                setLiveCaption(combined);
                scheduleSttPauseFlush(true);
              } else if (msg.type === 'final' && msg.text) {
                cancelPendingAiTriggerTimer();
                if (!sttCurrentUtteranceIdRef.current) {
                  sttCurrentUtteranceIdRef.current = createUtteranceId();
                }
                const cleanFinal = sanitizeSpeechText(msg.text);
                if (cleanFinal && !isLowValueFiller(cleanFinal)) {
                  sttFinalBufRef.current = sttFinalBufRef.current
                    ? `${sttFinalBufRef.current.trim()} ${cleanFinal}`.trim()
                    : cleanFinal;
                }
                sttActiveInterimRef.current = '';
                setSttBufferPreview(sttFinalBufRef.current);
                setLiveCaption(sttFinalBufRef.current);
                scheduleSttPauseFlush(false);
              } else if (msg.type === 'fallback') {
                sttCloudStreamActiveRef.current = false;
                sttPrimaryEngineRef.current = 'gemini-transcribe';
                setSttEngineStatus((prev) => ({
                  ...prev,
                  activeEngine: 'gemini-transcribe',
                  fallbackActive: true,
                  fallbackReason: msg.detail || 'Cloud Speech V2 fell back to Gemini Audio STT',
                  fallbackCount: prev.fallbackCount + 1,
                }));
              }
            } catch {}
          };
          ws.onerror = () => {
            sttCloudStreamActiveRef.current = false;
          };
          ws.onclose = () => {
            sttCloudStreamActiveRef.current = false;
          };
        } catch {}
      }

      processor.onaudioprocess = (event: AudioProcessingEvent) => {
        if (!isMountedRef.current || sttManualStopRef.current || micMutedRef.current) return;

        // Avoid feeding AI student speaker playback back into server transcription
        if (isAiSpeakingRef.current || Date.now() < echoGuardUntilRef.current) {
          sttPreRollRef.current = [];
          return;
        }

        const floatSamples = event.inputBuffer.getChannelData(0);
        let sqSum = 0;
        for (let i = 0; i < floatSamples.length; i++) {
          const s = floatSamples[i];
          sqSum += s * s;
        }
        const rms = Math.sqrt(sqSum / Math.max(1, floatSamples.length));
        const pcm16 = downsampleFloat32ToInt16(floatSamples, ctx.sampleRate, 16000);

        if (sttCloudStreamActiveRef.current && sttWsRef.current?.readyState === WebSocket.OPEN) {
          try {
            sttWsRef.current.send(
              new Uint8Array(pcm16.buffer as ArrayBuffer, pcm16.byteOffset, pcm16.byteLength)
            );
          } catch {}
          return;
        }

        if (sttPrimaryEngineRef.current === 'browser-stt') return;

        const speechThreshold = Math.max(0.018, sttNoiseFloorRef.current * 2.5);
        const isSpeech = rms >= speechThreshold;

        if (!sttSpeechActiveRef.current) {
          // Maintain ~500ms circular pre-roll so opening consonants are never clipped
          sttPreRollRef.current.push(pcm16);
          if (sttPreRollRef.current.length > 4) {
            sttPreRollRef.current.shift();
          }
          if (!isSpeech) {
            sttNoiseFloorRef.current = sttNoiseFloorRef.current * 0.92 + rms * 0.08;
            return;
          }
          // Voice onset detected — assign unique utteranceId & cancel any pending AI response check!
          cancelPendingAiTriggerTimer();
          sttSpeechActiveRef.current = true;
          sttCurrentUtteranceIdRef.current = createUtteranceId();
          sttUttChunksRef.current = [...sttPreRollRef.current];
          sttPreRollRef.current = [];
          sttUttSamplesRef.current = sttUttChunksRef.current.reduce((acc, c) => acc + c.length, 0);
          sttLastSpeechMsRef.current = Date.now();
          clearSttVadTimer();
          return;
        }

        sttUttChunksRef.current.push(pcm16);
        sttUttSamplesRef.current += pcm16.length;

        if (isSpeech) {
          cancelPendingAiTriggerTimer();
          sttLastSpeechMsRef.current = Date.now();
          clearSttVadTimer();
        } else if (!sttVadTimerRef.current) {
          scheduleVadSilenceCheck();
        }

        // Prevent overly large single-segment WAV payloads during continuous monologues (>20s)
        if (sttUttSamplesRef.current >= 16000 * 20) {
          finalizePendingSttUtterance(true);
        }
      };

      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      return true;
    } catch {
      sttAudioCaptureActiveRef.current = false;
      return false;
    }
  };

  const startMicStt = async () => {
    if (!MIC_STT_ENABLED) return false;
    sttManualStopRef.current = false;
    micMutedRef.current = false;
    setMicErrorDetail(null);

    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    // Request microphone permission cleanly first
    if (!sttStreamRef.current) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        const msg = 'Microphone access is unavailable in this environment. Continue in Text Mode.';
        setMicStatus('unavailable');
        setMicErrorDetail(msg);
        setErrorBanner(msg);
        setMicOn(false);
        return false;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (!isMountedRef.current || sttManualStopRef.current || micMutedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return false;
        }
        sttStreamRef.current = stream;
      } catch (err: any) {
        const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
        const notFound = err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError';
        const msg = denied
          ? 'Microphone permission denied. Allow microphone access in your browser settings, or continue in Text Mode.'
          : notFound
          ? 'No microphone detected. Connect a microphone or continue in Text Mode.'
          : 'Could not access the microphone. Continue in Text Mode.';
        setMicStatus('unavailable');
        setMicErrorDetail(msg);
        setErrorBanner(msg);
        setMicOn(false);
        return false;
      }
    }

    // Start primary Web Audio 16kHz PCM capture (Cloud Speech V2 stream or Gemini Audio Transcription)
    const audioCaptureStarted = startWebAudioCapture(sttStreamRef.current);

    if (!audioCaptureStarted && SR && sttPrimaryEngineRef.current !== 'browser-stt') {
      sttPrimaryEngineRef.current = 'browser-stt';
      setSttEngineStatus((prev) => ({
        ...prev,
        activeEngine: 'browser-stt',
        fallbackActive: true,
        fallbackReason: 'Web Audio capture unavailable in this browser; falling back to Browser STT',
        fallbackCount: prev.fallbackCount + 1,
      }));
    }

    if (!SR) {
      if (audioCaptureStarted && sttPrimaryEngineRef.current !== 'browser-stt') {
        setMicOn(true);
        setMicStatus(requestInFlightRef.current ? 'processing' : 'listening');
        return true;
      }
      const msg =
        'Speech-to-text is unavailable in this browser. Use Chrome or Edge, or continue in Text Mode.';
      setMicStatus('unavailable');
      setMicErrorDetail(msg);
      setErrorBanner(msg);
      setMicOn(false);
      return false;
    }

    try {
      clearSttRetryTimer();
      if (sttRecRef.current) {
        try {
          sttRecRef.current.onresult = null;
          sttRecRef.current.onerror = null;
          sttRecRef.current.onend = null;
          sttRecRef.current.stop();
        } catch {}
        sttRecRef.current = null;
      }

      const rec = new SR();
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 3;
      rec.lang = STT_ENGLISH_LOCALES[sttLocaleIdxRef.current] || 'en-US';

      rec.onstart = () => {
        if (!isMountedRef.current || sttManualStopRef.current) return;
        sttRetryCountRef.current = 0;
        sttErrorRetryCountRef.current = 0;
        setMicOn(true);
        setMicStatus(requestInFlightRef.current ? 'processing' : 'listening');
        setErrorBanner((prev) =>
          prev && /microphone|speech-to-text/i.test(prev) ? null : prev
        );
      };

      rec.onresult = (event: any) => {
        if (!isMountedRef.current || sttManualStopRef.current || micMutedRef.current) return;
        if (sttCloudStreamActiveRef.current) return;

        let newFinalChunk = '';
        let activeInterim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const resultList = event.results[i];
          const alternatives: Array<{ transcript: string; confidence?: number }> = [];
          for (let k = 0; k < resultList.length; k++) {
            const alt = resultList[k];
            if (alt?.transcript) {
              alternatives.push({
                transcript: String(alt.transcript),
                confidence: typeof alt.confidence === 'number' ? alt.confidence : 0,
              });
            }
          }
          const piece = selectBestSpeechAlternative(alternatives);
          if (resultList.isFinal) {
            newFinalChunk += ` ${piece}`;
          } else {
            activeInterim += ` ${piece}`;
          }
        }

        const candidateRaw = `${newFinalChunk} ${activeInterim}`.trim();
        const candidateClean = sanitizeSpeechText(candidateRaw);
        if (!candidateClean) return;

        // Echo suppression + intentional teacher barge-in while an AI student is speaking
        if (isAiSpeakingRef.current || Date.now() < echoGuardUntilRef.current) {
          const aiText = activeSpokenTextRef.current;
          if (aiText && isLikelyEchoOfAiSpeech(candidateClean, aiText)) {
            return;
          }
          const words = candidateClean.split(/\s+/).filter(Boolean);
          const intentionalBargeIn = isInterruptCue(candidateClean) || words.length >= 2;
          if (!intentionalBargeIn) {
            return;
          }
          stopStudentAudio();
        }

        // Cancel pending AI trigger check immediately whenever teacher keeps speaking
        cancelPendingAiTriggerTimer();

        if (sttSpeechActiveRef.current) {
          sttLastSpeechMsRef.current = Date.now();
          if (sttVadTimerRef.current) scheduleVadSilenceCheck();
        }

        // STRICT SEPARATION WHEN SERVER AUDIO CAPTURE IS ACTIVE:
        // Browser SpeechRecognition is ONLY used for temporary live captioning —
        // NEVER triggers duplicate submission while server audio transcription is authoritative!
        const serverSttActive =
          audioCaptureStarted && sttPrimaryEngineRef.current !== 'browser-stt';

        if (serverSttActive) {
          // Only show latest temporary interim text while speaking current utterance
          const tempCaption = candidateClean;
          sttActiveInterimRef.current = sanitizeSpeechText(activeInterim);
          if (newFinalChunk.trim()) {
            const chunk = sanitizeSpeechText(newFinalChunk);
            if (chunk && !isLowValueFiller(chunk)) {
              sttFinalBufRef.current = chunk;
            }
          }
          setLiveCaption(tempCaption);
          return;
        }

        // Browser-only STT mode (fallback): buffer and schedule ~1s pause finalization
        clearSttPauseTimer();
        if (!sttCurrentUtteranceIdRef.current) {
          sttCurrentUtteranceIdRef.current = createUtteranceId();
        }
        if (newFinalChunk.trim()) {
          const cleanFinal = sanitizeSpeechText(newFinalChunk);
          if (cleanFinal && !isLowValueFiller(cleanFinal)) {
            const existingNorm = normalizeTranscriptForDedup(sttFinalBufRef.current);
            const chunkNorm = normalizeTranscriptForDedup(cleanFinal);
            if (!chunkNorm || !existingNorm.endsWith(chunkNorm)) {
              sttFinalBufRef.current = sttFinalBufRef.current
                ? `${sttFinalBufRef.current.trim()} ${cleanFinal}`.trim()
                : cleanFinal;
            }
          }
        }

        const cleanInterim = sanitizeSpeechText(activeInterim);
        sttActiveInterimRef.current = cleanInterim;

        const combinedPreview = `${sttFinalBufRef.current} ${cleanInterim}`.trim();
        setSttBufferPreview(sttFinalBufRef.current.trim());
        setLiveCaption(combinedPreview);

        if (!cleanInterim && sttFinalBufRef.current.trim()) {
          scheduleSttPauseFlush(false);
        } else if (cleanInterim && combinedPreview) {
          scheduleSttPauseFlush(true);
        }
      };

      rec.onerror = (event: any) => {
        const code = event?.error;
        if (code === 'no-speech' || code === 'aborted') {
          return;
        }
        if (code === 'language-not-supported') {
          if (sttLocaleIdxRef.current < STT_ENGLISH_LOCALES.length - 1) {
            sttLocaleIdxRef.current += 1;
            rec.lang = STT_ENGLISH_LOCALES[sttLocaleIdxRef.current];
          }
          return;
        }
        if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
          const msg =
            code === 'audio-capture'
              ? 'Microphone hardware is unavailable. Check your device or use Text Mode.'
              : 'Microphone permission was blocked. Allow microphone access or use Text Mode.';
          stopMicStt(true);
          setMicStatus('unavailable');
          setMicErrorDetail(msg);
          setErrorBanner(msg);
          return;
        }
        if (code === 'network') {
          sttErrorRetryCountRef.current += 1;
          if (!audioCaptureStarted) {
            setMicErrorDetail('Temporary speech recognition network issue — retrying…');
          }
        }
      };

      rec.onend = () => {
        if (!isMountedRef.current || sttManualStopRef.current || micMutedRef.current) return;
        if (interactionModeRef.current !== 'mic') return;
        if (sttErrorRetryCountRef.current >= 5) {
          if (audioCaptureStarted && sttPrimaryEngineRef.current !== 'browser-stt') {
            return;
          }
          setMicOn(false);
          setMicStatus('unavailable');
          const msg =
            'Speech recognition encountered repeated network errors. Click Retry Mic or switch to Text Mode.';
          setMicErrorDetail(msg);
          setErrorBanner(msg);
          return;
        }
        const delay = sttErrorRetryCountRef.current > 0 ? 450 * Math.pow(2, Math.min(sttErrorRetryCountRef.current, 3)) : 120;
        clearSttRetryTimer();
        sttRetryTimerRef.current = window.setTimeout(() => {
          if (!isMountedRef.current || sttManualStopRef.current || micMutedRef.current) return;
          if (interactionModeRef.current !== 'mic') return;
          try {
            rec.start();
          } catch {
            startMicStt();
          }
        }, delay);
      };

      rec.start();
      sttRecRef.current = rec;
      setMicOn(true);
      setMicStatus(requestInFlightRef.current ? 'processing' : 'listening');
      return true;
    } catch {
      if (audioCaptureStarted && sttPrimaryEngineRef.current !== 'browser-stt') {
        setMicOn(true);
        setMicStatus(requestInFlightRef.current ? 'processing' : 'listening');
        return true;
      }
      const msg = 'Could not start speech recognition. Click Unmute to retry or switch to Text Mode.';
      setMicStatus('unavailable');
      setMicErrorDetail(msg);
      setErrorBanner(msg);
      setMicOn(false);
      return false;
    }
  };

  const switchInteractionMode = async (next: InteractionMode) => {
    if (next === interactionMode) {
      if (next === 'mic' && (micMutedRef.current || micStatus === 'muted' || micStatus === 'unavailable')) {
        await startMicStt();
      }
      return;
    }
    setInteractionMode(next);
    interactionModeRef.current = next;
    if (next === 'text') {
      micMutedRef.current = true;
      stopMicStt(true);
      discardSttBuffer();
      setMicStatus('muted');
      setMicErrorDetail(null);
    } else {
      micMutedRef.current = false;
      setMicErrorDetail(null);
      await startMicStt();
    }
  };

  const toggleMicMute = async () => {
    if (interactionModeRef.current !== 'mic') {
      await switchInteractionMode('mic');
      return;
    }
    if (micStatus === 'listening' || micStatus === 'processing') {
      micMutedRef.current = true;
      stopMicStt(true);
      setMicStatus('muted');
    } else {
      micMutedRef.current = false;
      await startMicStt();
    }
  };

  // Dormant legacy helpers kept modular for future Gemini Live restoration
  const stopSpeechRecFallback = () => {
    stopMicStt(false);
  };

  const startSpeechRecFallback = () => {
    return false;
  };

  const stopLiveVoice = () => {
    manualLiveStopRef.current = true;
    if (pauseTimerRef.current) {
      window.clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }
    pendingUtteranceRef.current = '';
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    stopSpeechRecFallback();
    try {
      liveWsRef.current?.send(JSON.stringify({ type: 'stop' }));
      liveWsRef.current?.close();
    } catch {}
    liveWsRef.current = null;
    liveSessionActiveRef.current = false;
    bargeInFramesRef.current = 0;
    liveTeacherBufRef.current = '';
    liveStudentBufRef.current = '';
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
    try {
      inputAudioCtxRef.current?.close();
    } catch {}
    inputAudioCtxRef.current = null;
    setMicOn(false);
    setLiveStatus('off');
    if (!liveQuotaExhaustedRef.current) {
      setConnectionBadge('disconnected');
      setConnectionDetail('Text mode ready');
    }
    setLiveCaption('');
  };

  const connectLiveWs = (micStream: MediaStream) => {
    // Prevent duplicate connections when a persistent session is already open
    if (liveWsRef.current && liveWsRef.current.readyState === WebSocket.OPEN) {
      return;
    }
    if (!LIVE_VOICE_ENABLED) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws/live`);
    liveWsRef.current = ws;

    ws.onopen = () => {
      reconnectAttemptsRef.current = 0;
      setConnectionBadge('reconnecting');
      setConnectionDetail('Opening persistent Live audio…');
      ws.send(
        JSON.stringify({
          type: 'start',
          topic: config.topic,
          subject: config.subject,
          difficulty: config.difficulty,
          language: 'English',
          activeStudents: studentsRef.current.map((s) => ({
            id: s.id,
            name: s.name,
            role: s.role,
            understanding: s.understanding,
          })),
          leadVoice: 'Puck',
        })
      );
    };

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);

        if (msg.type === 'ready') {
          stopSpeechRecFallback();
          liveSessionActiveRef.current = true;
          liveQuotaExhaustedRef.current = false;
          setLiveStatus('active');
          setConnectionBadge('connected');
          setConnectionDetail(
            msg.connectMs ? `Live Audio (${msg.connectMs}ms)` : 'Live Audio active'
          );
          setLiveCaption('Connected — speak continuously; students listen live & you can interrupt anytime');

          try {
            inputAudioCtxRef.current?.close();
          } catch {}
          const inputCtx = new AudioContext({ sampleRate: 16000 });
          inputAudioCtxRef.current = inputCtx;
          const src = inputCtx.createMediaStreamSource(micStream);
          const proc = inputCtx.createScriptProcessor(2048, 1, 1);
          src.connect(proc);
          proc.connect(inputCtx.destination);
          proc.onaudioprocess = (e) => {
            if (ws.readyState !== WebSocket.OPEN || !liveSessionActiveRef.current) return;
            const channel = e.inputBuffer.getChannelData(0);

            // Compute RMS energy for instant local teacher barge-in while student speaks
            let sumSq = 0;
            for (let i = 0; i < channel.length; i++) sumSq += channel[i] * channel[i];
            const rms = Math.sqrt(sumSq / channel.length);

            if (isAiSpeakingRef.current) {
              if (rms > 0.036) {
                bargeInFramesRef.current += 1;
                if (bargeInFramesRef.current >= 3) {
                  // Teacher started speaking over the student — cut off audio immediately!
                  bargeInFramesRef.current = 0;
                  stopStudentAudio();
                  setConnectionBadge('listening');
                  setLiveCaption('Listening…');
                }
              } else {
                bargeInFramesRef.current = 0;
              }
            } else {
              bargeInFramesRef.current = 0;
            }

            // Stream audio continuously so gemini-4-live understands progressively & detects barge-in
            const b64 = pcmFloatToBase64(channel);
            ws.send(JSON.stringify({ type: 'audio', data: b64 }));
          };
          return;
        }

        if (msg.type === 'status') {
          const st = msg.status as ConnectionBadge;
          if (st === 'quota_exhausted') {
            liveQuotaExhaustedRef.current = true;
            liveSessionActiveRef.current = false;
            setConnectionBadge('quota_exhausted');
            setConnectionDetail('Text fallback active');
            if (msg.message) setErrorBanner(msg.message);
          } else if (st === 'rate_limited') {
            setConnectionBadge('rate_limited');
            setConnectionDetail('Cooling down briefly');
            if (msg.message) setErrorBanner(msg.message);
          } else if (st === 'reconnecting') {
            setConnectionBadge('reconnecting');
            setConnectionDetail(msg.message || 'Connecting…');
          } else if (st === 'listening') {
            if (!isAiSpeakingRef.current) setConnectionBadge('listening');
            setConnectionDetail('Live Audio · Listening');
          } else if (st === 'student_speaking') {
            setConnectionBadge('student_speaking');
          } else if (st === 'disconnected') {
            liveSessionActiveRef.current = false;
            if (!liveQuotaExhaustedRef.current) {
              setConnectionBadge('disconnected');
              setConnectionDetail('Text mode ready');
            }
          }
          return;
        }

        if (msg.type === 'targetLocked') {
          lockedTargetStudentIdRef.current = msg.speakerId ? String(msg.speakerId).toLowerCase() : null;
          if (lockedTargetStudentIdRef.current) {
            activeLiveSpeakerRef.current = lockedTargetStudentIdRef.current;
          }
          return;
        }

        if (msg.type === 'studentState' && msg.speakerId) {
          const sid = validateSpeakerId(String(msg.speakerId));
          activeLiveSpeakerRef.current = sid;
          const delta = Number(msg.understandingDelta) || 0;
          const reaction = (msg.reaction || 'curious') as StudentReaction;
          const isHandRaise = msg.action === 'raise_hand';

          setStudents((prev) =>
            prev.map((s) =>
              s.id.toLowerCase() === sid
                ? {
                    ...s,
                    understanding: Math.max(5, Math.min(100, s.understanding + delta)),
                    reaction,
                    handRaised: isHandRaise,
                    handRaiseReason: isHandRaise ? msg.handRaiseReason || 'Has a question' : undefined,
                  }
                : s
            )
          );
          if (isHandRaise) {
            const raised = studentsRef.current.find((s) => s.id.toLowerCase() === sid);
            if (raised) {
              setLiveCaption(`${raised.name} raised a hand`);
            }
          } else {
            setActiveSpeakerId(sid);
          }
          return;
        }

        if (msg.type === 'audio' && msg.data) {
          const sid = validateSpeakerId(String(msg.speakerId || activeLiveSpeakerRef.current || 'zahid'));
          setActiveSpeakerId(sid);
          setConnectionBadge('student_speaking');
          // In Native Live mode play ultra-low-latency 24kHz PCM directly (zero TTS quota!)
          if (voiceModeRef.current === 'native_live' && voiceEnabledRef.current) {
            enqueuePcmChunk(msg.data, sid, turnSeqRef.current);
          }
          return;
        }

        if (msg.type === 'interrupted') {
          stopStudentAudio();
          liveStudentBufRef.current = '';
          setConnectionBadge('listening');
          setLiveCaption('Interrupted — listening to you');
          return;
        }

        if (msg.type === 'interimTranscript' && msg.text) {
          const txt = String(msg.text).trim();
          liveTeacherBufRef.current = txt;
          const foundName = detectAddressedStudent(txt);
          if (foundName) {
            const foundStu = studentsRef.current.find((s) => s.name === foundName);
            if (foundStu) lockedTargetStudentIdRef.current = foundStu.id;
          } else if (isWholeClassPrompt(txt)) {
            lockedTargetStudentIdRef.current = null;
          }
          setLiveCaption(`Hearing: ${txt}`);
          return;
        }

        if (msg.type === 'inputTranscript' && msg.text) {
          const chunk = String(msg.text).trim();
          if (chunk) {
            const foundName = detectAddressedStudent(chunk);
            if (foundName) {
              const foundStu = studentsRef.current.find((s) => s.name === foundName);
              if (foundStu) lockedTargetStudentIdRef.current = foundStu.id;
            } else if (isWholeClassPrompt(chunk)) {
              lockedTargetStudentIdRef.current = null;
            }
            setLiveCaption(`You: ${chunk}`);
          }
          return;
        }

        if (msg.type === 'inputTranscriptFinal' && msg.text) {
          const text = String(msg.text).trim();
          if (text) {
            const foundName = detectAddressedStudent(text);
            if (foundName) {
              const foundStu = studentsRef.current.find((s) => s.name === foundName);
              if (foundStu) lockedTargetStudentIdRef.current = foundStu.id;
            } else if (isWholeClassPrompt(text)) {
              lockedTargetStudentIdRef.current = null;
            }
            const nowElapsed = elapsedRef.current;
            const teacherMsg: TranscriptMessage = {
              id: `t_live_${Date.now()}`,
              speakerId: 'teacher',
              speakerName: settings.teacherName || 'Teacher',
              speakerRole: 'teacher',
              text,
              timestampMs: Date.now(),
              elapsedSeconds: nowElapsed,
              timestampLabel: formatTimeMMSS(nowElapsed),
            };
            setTranscript((prev) => {
              const updated = [...prev, teacherMsg];
              transcriptRef.current = updated;
              return updated;
            });
          }
          return;
        }

        if (msg.type === 'outputTranscriptDelta' && msg.text) {
          liveStudentBufRef.current += String(msg.text);
          const sid = validateSpeakerId(String(msg.speakerId || activeLiveSpeakerRef.current || 'zahid'));
          const stu = studentsRef.current.find((s) => s.id.toLowerCase() === sid);
          const shown = stripIntro(liveStudentBufRef.current);
          setLiveCaption(`${stu?.name || 'Student'}: ${shown}`);
          return;
        }

        if (msg.type === 'outputTranscriptFinal' && msg.text) {
          const sid = validateSpeakerId(String(msg.speakerId || activeLiveSpeakerRef.current || 'zahid'));
          const displayOut = stripIntro(String(msg.text));
          liveStudentBufRef.current = '';
          if (displayOut) {
            const stu = studentsRef.current.find((s) => s.id.toLowerCase() === sid) || studentsRef.current[0];
            if (displayOut.includes('?')) {
              lastQuestionStudentIdRef.current = stu.id;
            }
            const nowElapsed = elapsedRef.current;
            setStudents((prev) =>
              prev.map((s) => (s.id === stu.id ? { ...s, lastMessage: displayOut } : s))
            );
            setTranscript((prev) => {
              const updated = [
                ...prev,
                {
                  id: `s_live_${Date.now()}`,
                  speakerId: stu.id,
                  speakerName: stu.name,
                  speakerRole: 'student' as const,
                  text: displayOut,
                  timestampMs: Date.now(),
                  elapsedSeconds: nowElapsed,
                  timestampLabel: formatTimeMMSS(nowElapsed),
                  reaction: stu.reaction,
                  handRaised: false,
                  avatarUrl: stu.avatarUrl,
                },
              ];
              transcriptRef.current = updated;
              return updated;
            });

            // In 3 Distinct Voices mode, keep the SAME persistent Live session for listening/barge-in
            // and speak strictly using the validated student's unique assigned voice & authentic pronunciation
            if (voiceModeRef.current === 'distinct_voices' && voiceEnabledRef.current) {
              speakStudentLine(stu.id, displayOut);
            }
          }
          return;
        }

        if (msg.type === 'turnComplete') {
          if (
            (voiceModeRef.current === 'native_live' && scheduledSourcesRef.current.length === 0) ||
            (voiceModeRef.current === 'distinct_voices' && (!voiceEnabledRef.current || !isAiSpeakingRef.current))
          ) {
            setActiveSpeakerId(null);
            if (liveSessionActiveRef.current) setConnectionBadge('listening');
          }
          return;
        }

        if (msg.type === 'fallback') {
          liveSessionActiveRef.current = false;
          liveQuotaExhaustedRef.current = msg.reason === 'daily_quota';
          setLiveStatus('active');
          setConnectionBadge(msg.reason === 'daily_quota' ? 'quota_exhausted' : 'rate_limited');
          setConnectionDetail('Text + 3 Browser Voices');
          startSpeechRecFallback();
          return;
        }

        if (msg.type === 'error') {
          liveSessionActiveRef.current = false;
          if (!startSpeechRecFallback()) {
            setConnectionBadge('disconnected');
            setErrorBanner(`${msg.message} Text mode remains active.`);
          }
        }
      } catch {}
    };

    ws.onclose = () => {
      liveSessionActiveRef.current = false;
      if (manualLiveStopRef.current || !micStreamRef.current) return;
      // Never auto-retry if daily quota is exhausted
      if (liveQuotaExhaustedRef.current) {
        setConnectionBadge('quota_exhausted');
        setConnectionDetail('Text + 3 Browser Voices');
        startSpeechRecFallback();
        return;
      }
      if (reconnectAttemptsRef.current < 2) {
        const attempt = reconnectAttemptsRef.current;
        reconnectAttemptsRef.current += 1;
        const backoff = Math.min(4500, 1200 * Math.pow(2, attempt) + Math.floor(Math.random() * 400));
        setConnectionBadge('reconnecting');
        setConnectionDetail(`Reconnecting (${reconnectAttemptsRef.current}/2)…`);
        setLiveCaption('Reconnecting persistent Live session…');
        reconnectTimerRef.current = window.setTimeout(() => {
          if (!manualLiveStopRef.current && micStreamRef.current && !liveQuotaExhaustedRef.current) {
            connectLiveWs(micStreamRef.current);
          }
        }, backoff);
      } else {
        setConnectionBadge('disconnected');
        setConnectionDetail('Speech fallback active');
        startSpeechRecFallback();
      }
    };

    ws.onerror = () => {
      // Handled gracefully by onclose backoff / quota-safe fallback
    };
  };

  // Teacher-led Hands-Free Live Mic (temporarily disabled when LIVE_VOICE_ENABLED is false)
  const toggleLiveVoice = async () => {
    if (!LIVE_VOICE_ENABLED) {
      stopLiveVoice();
      return;
    }
    if (liveStatus === 'active' || liveStatus === 'connecting') {
      stopLiveVoice();
      return;
    }
    manualLiveStopRef.current = false;
    reconnectAttemptsRef.current = 0;
    setErrorBanner(null);
    setLiveStatus('connecting');
    // Unlock browser AudioContext cleanly inside the user click gesture
    try {
      getOutputAudioCtx();
    } catch {}
    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      micStreamRef.current = micStream;
      setMicOn(true);
      connectLiveWs(micStream);
    } catch {
      setErrorBanner('Microphone permission denied or unavailable. Use the text input below to teach.');
      stopLiveVoice();
    }
  };

  const captureCameraFramingCheck = async () => {
    if (!videoRef.current || !cameraOn || videoRef.current.readyState < 2) {
      setErrorBanner('Turn on your camera first and wait for video preview to start before checking framing.');
      return;
    }
    try {
      const c = document.createElement('canvas');
      c.width = 480;
      c.height = 360;
      const ctx = c.getContext('2d');
      ctx?.drawImage(videoRef.current, 0, 0, c.width, c.height);
      const frameBase64 = c.toDataURL('image/jpeg', 0.72);

      const res = await fetch('/api/evaluation/camera-framing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ frameBase64 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not evaluate framing.');
      setCameraObservation(data);
    } catch (err: any) {
      setErrorBanner(err.message || 'Camera framing check failed.');
    }
  };

  // Grant permission manually to a student with a raised hand (optional; voice calling by name also works hands-free)
  const allowStudentToSpeak = (st: AIStudentProfile) => {
    if (st.pendingQuestion) {
      const cleanQ = stripIntro(st.pendingQuestion);
      const nowElapsed = elapsedRef.current;
      lastQuestionStudentIdRef.current = st.id;
      setStudents((prev) =>
        prev.map((item) =>
          item.id === st.id
            ? {
                ...item,
                handRaised: false,
                handRaiseReason: undefined,
                pendingQuestion: undefined,
                lastMessage: cleanQ,
              }
            : item
        )
      );
      setTranscript((prev) => [
        ...prev,
        {
          id: `s_${Date.now()}_${st.id}`,
          speakerId: st.id,
          speakerName: st.name,
          speakerRole: 'student',
          text: cleanQ,
          timestampMs: Date.now(),
          elapsedSeconds: nowElapsed,
          timestampLabel: formatTimeMMSS(nowElapsed),
          reaction: st.reaction,
          handRaised: false,
          avatarUrl: st.avatarUrl,
        },
      ]);
      speakStudentLine(st.id, cleanQ);
      return;
    }
    sendTeacherTurn(`Go ahead, ${st.name}.`, st.name, false);
  };

  // Sends finalized/accumulated classroom transcript context to AI students WITHOUT re-adding
  // duplicate teacher messages to the conversation log.
  const requestStudentResponseForTranscript = async (
    accumulatedTeacherText: string,
    options?: {
      explicitAddressedIds?: string[];
      addressedStudentOverride?: string;
      autoVoiceMode?: boolean;
      uncertainTranscript?: boolean;
    }
  ) => {
    const text = accumulatedTeacherText.trim();
    if (!text) return;

    turnAbortRef.current?.abort();
    stopStudentAudio();
    const mySeq = ++turnSeqRef.current;
    const controller = new AbortController();
    turnAbortRef.current = controller;
    requestInFlightRef.current = true;
    const clientTimeoutId = window.setTimeout(() => controller.abort(), 16000);

    const activeIds = studentsRef.current.map((s) => s.id);
    const confident = detectConfidentStudentTargets(text, activeIds, {
      allowWeakVariants: !options?.uncertainTranscript,
    });
    const detectedAllNames = options?.addressedStudentOverride
      ? [options.addressedStudentOverride]
      : options?.explicitAddressedIds?.length
      ? options.explicitAddressedIds
      : confident.targetedIds.map(
          (id) => studentsRef.current.find((s) => s.id.toLowerCase() === id)?.name || id
        );

    if (detectedAllNames.length === 1) {
      const targetStu = studentsRef.current.find(
        (s) =>
          s.name.toLowerCase() === detectedAllNames[0].toLowerCase() ||
          s.id.toLowerCase() === detectedAllNames[0].toLowerCase()
      );
      if (targetStu) lockedTargetStudentIdRef.current = targetStu.id;
    } else if (detectedAllNames.length > 1 || isWholeClassPrompt(text)) {
      lockedTargetStudentIdRef.current = null;
    }

    const addressedStudents = detectedAllNames;
    const addressedStudent =
      detectedAllNames.length === 1
        ? detectedAllNames[0]
        : detectedAllNames.length === 0 && lockedTargetStudentIdRef.current
        ? studentsRef.current.find((s) => s.id === lockedTargetStudentIdRef.current)?.name
        : undefined;

    const tStart = performance.now();
    const nowElapsed = elapsedRef.current;
    setSending(true);
    setErrorBanner(null);

    try {
      const whiteboardImage =
        shareContextRef.current && activeToolRef.current === 'whiteboard'
          ? whiteboardRef.current?.getSnapshotDataUrl() || undefined
          : undefined;

      const res = await fetch('/api/classroom/turn-and-speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: config.topic,
          subject: config.subject,
          difficulty: config.difficulty,
          language: 'English',
          teacherMessage: text,
          addressedStudent,
          addressedStudents,
          uncertainTranscript: Boolean(options?.uncertainTranscript),
          lastQuestionStudentId: lastQuestionStudentIdRef.current,
          activeStudents: studentsRef.current,
          transcript: transcriptRef.current.slice(-20),
          elapsedSeconds: nowElapsed,
          contextConsent: shareContextRef.current,
          codeSnapshot: shareContextRef.current ? codeRef.current : '',
          codeOutput: shareContextRef.current ? codeOutputRef.current : '',
          whiteboardImage,
          pdfContextText: shareContextRef.current
            ? `${pdfNameRef.current || ''}\n${pdfNoteRef.current}`
            : '',
          speakAudio: false,
          autoVoiceMode: Boolean(options?.autoVoiceMode),
        }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        let errText = `Server returned HTTP ${res.status}`;
        try {
          const errJson = await res.json();
          if (errJson?.code === 'DAILY_QUOTA_EXHAUSTED') {
            setConnectionBadge('quota_exhausted');
            setConnectionDetail('Daily quota reached');
          } else if (errJson?.code === 'RESOURCE_EXHAUSTED' || res.status === 429) {
            setConnectionBadge('rate_limited');
            setConnectionDetail('Temporary rate limit');
          }
          if (errJson?.error) errText = errJson.error;
        } catch {}
        throw new Error(errText);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let speakingStudent: AIStudentProfile | null = null;
      let speakingText = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done || mySeq !== turnSeqRef.current) break;
        buf += decoder.decode(value, { stream: true });
        const frames = buf.split('\n\n');
        buf = frames.pop() || '';

        for (const frame of frames) {
          const eventMatch = frame.match(/^event:\s*(.+)$/m);
          const dataMatch = frame.match(/^data:\s*(.+)$/m);
          if (!eventMatch || !dataMatch) continue;
          const ev = eventMatch[1].trim();
          const data = JSON.parse(dataMatch[1]);

          if (ev === 'turn') {
            lastLatencyRef.current = Math.round(performance.now() - tStart);
            setSending(false);

            const responses: Array<{
              studentId: string;
              message: string;
              reaction: StudentReaction;
              handRaised: boolean;
              understandingDelta: number;
            }> = Array.isArray(data.responses) ? data.responses : [];

            const pendingHandRaises: Array<{
              studentId: string;
              reason: string;
              reaction: StudentReaction;
              pendingQuestion: string;
            }> = data.pendingHandRaises || [];

            const studentUpdates: Array<{
              studentId: string;
              reaction: StudentReaction;
              understandingDelta: number;
            }> = data.studentUpdates || [];

            if (data.teacherTip) setTeacherTip(data.teacherTip);

            setStudents((prev) =>
              prev.map((st) => {
                const speakerMatch = responses.find(
                  (r) => r.studentId.toLowerCase() === st.id.toLowerCase()
                );
                const handMatch = pendingHandRaises.find(
                  (h) => h.studentId.toLowerCase() === st.id.toLowerCase()
                );
                const passiveMatch = studentUpdates.find(
                  (u) => u.studentId.toLowerCase() === st.id.toLowerCase()
                );

                if (speakerMatch) {
                  const cleanMsg = stripIntro(speakerMatch.message);
                  return {
                    ...st,
                    understanding: Math.max(
                      5,
                      Math.min(100, st.understanding + (speakerMatch.understandingDelta || 0))
                    ),
                    reaction: speakerMatch.reaction,
                    handRaised: false,
                    handRaiseReason: undefined,
                    pendingQuestion: undefined,
                    lastMessage: cleanMsg,
                  };
                }
                if (handMatch) {
                  return {
                    ...st,
                    understanding: Math.max(
                      5,
                      Math.min(100, st.understanding + (passiveMatch?.understandingDelta || 0))
                    ),
                    reaction: handMatch.reaction,
                    handRaised: true,
                    handRaiseReason: handMatch.reason,
                    pendingQuestion: stripIntro(handMatch.pendingQuestion),
                  };
                }
                if (passiveMatch) {
                  return {
                    ...st,
                    understanding: Math.max(
                      5,
                      Math.min(100, st.understanding + (passiveMatch.understandingDelta || 0))
                    ),
                    reaction: passiveMatch.reaction,
                  };
                }
                return st;
              })
            );

            if (responses.length > 0) {
              const newMessages: TranscriptMessage[] = responses.map((r, idx) => {
                const profile =
                  studentsRef.current.find(
                    (s) => s.id.toLowerCase() === r.studentId.toLowerCase()
                  ) || studentsRef.current[0];
                const cleanMsg = stripIntro(r.message);
                if (cleanMsg.includes('?') || r.reaction === 'confused') {
                  lastQuestionStudentIdRef.current = profile.id;
                } else if (data.resolvedPriorQuestion && responses.length === 1) {
                  lastQuestionStudentIdRef.current = null;
                }
                return {
                  id: `s_${Date.now()}_${profile.id}_${idx}`,
                  speakerId: profile.id,
                  speakerName: profile.name,
                  speakerRole: 'student',
                  text: cleanMsg,
                  timestampMs: Date.now() + idx,
                  elapsedSeconds: nowElapsed + 1 + idx,
                  timestampLabel: formatTimeMMSS(nowElapsed + 1 + idx),
                  reaction: r.reaction,
                  handRaised: false,
                  avatarUrl: profile.avatarUrl,
                };
              });

              if (newMessages.length > 0) {
                const firstMsg = newMessages[0];
                speakingStudent =
                  studentsRef.current.find(
                    (s) => s.id.toLowerCase() === firstMsg.speakerId.toLowerCase()
                  ) || studentsRef.current[0];
                speakingText = firstMsg.text;
              }

              setTranscript((prev) => {
                const updated = [...prev, ...newMessages];
                transcriptRef.current = updated;
                return updated;
              });

              if (STUDENT_TTS_ENABLED && voiceEnabledRef.current && newMessages.length > 0) {
                enqueueStudentResponses(
                  newMessages.map((m) => ({ studentId: m.speakerId, text: m.text })),
                  mySeq
                );
              }
            } else if (pendingHandRaises.length > 0) {
              const raised = studentsRef.current.find(
                (s) => s.id.toLowerCase() === pendingHandRaises[0].studentId.toLowerCase()
              );
              if (raised) {
                setTranscript((prev) => [
                  ...prev,
                  {
                    id: `sys_hr_${Date.now()}`,
                    speakerId: 'system',
                    speakerName: 'Classroom',
                    speakerRole: 'system',
                    text: `${raised.name} raised a hand — type to "${raised.name}" or click Let speak.`,
                    timestampMs: Date.now(),
                    elapsedSeconds: nowElapsed + 1,
                    timestampLabel: formatTimeMMSS(nowElapsed + 1),
                  },
                ]);
              }
            }
          } else if (ev === 'audio' && data.data && speakingStudent) {
            enqueuePcmChunk(data.data, speakingStudent.id, mySeq);
          } else if (ev === 'audio_end' || ev === 'done') {
            if (
              mySeq === turnSeqRef.current &&
              !isPlayingQueueRef.current &&
              !isAiSpeakingRef.current &&
              scheduledSourcesRef.current.length === 0 &&
              !activeAudioRef.current
            ) {
              setLoadingVoiceId(null);
              setActiveSpeakerId(null);
              isAiSpeakingRef.current = false;
            }
          } else if (ev === 'tts_fallback' && speakingStudent && speakingText) {
            enqueueStudentResponses([{ studentId: speakingStudent.id, text: speakingText }], mySeq);
          } else if (ev === 'error') {
            setErrorBanner(data.message || 'Temporary connection issue — ready for your next turn.');
          }
        }
      }
    } catch (err: any) {
      if (mySeq !== turnSeqRef.current) return;
      if (err?.name === 'AbortError') {
        setSending(false);
        return;
      }
      setErrorBanner(
        err.message || 'Temporary issue getting a student reply. Your transcript is saved — please try again.'
      );
    } finally {
      window.clearTimeout(clientTimeoutId);
      requestInFlightRef.current = false;
      if (mySeq === turnSeqRef.current) {
        setSending(false);
        if (isMountedRef.current && interactionModeRef.current === 'mic' && !micMutedRef.current) {
          setMicStatus((prev) =>
            sttRecRef.current || sttAudioCaptureActiveRef.current
              ? 'listening'
              : prev === 'unavailable'
              ? 'unavailable'
              : 'muted'
          );
        }
      }
    }
  };

  // Used by Text Mode submit & "Call on <Student>" button
  const sendTeacherTurn = async (
    textOverride?: string,
    addressedStudentOverride?: string,
    _autoVoiceMode = false,
    inputSource: 'text' | 'mic' = 'text'
  ) => {
    const text = (textOverride ?? teacherInput).trim();
    if (!text) return;
    if (requestInFlightRef.current) return;

    const uttId = createUtteranceId();
    if (!textOverride) setTeacherInput('');

    commitTeacherUtterance({
      text,
      utteranceId: uttId,
      engine: inputSource === 'text' ? 'text' : sttEngineStatus.activeEngine,
      uncertain: false,
      inputSource,
      rawBeforeNormalize: text,
      explicitAddressedIds: addressedStudentOverride ? [addressedStudentOverride] : undefined,
    });
  };

  const saveEditedTranscriptMessage = (msgId: string) => {
    const updatedText = sanitizeSpeechText(editingDraft);
    setEditingMsgId(null);
    setEditingDraft('');
    if (!updatedText || updatedText.length < 2) return;
    setTranscript((prev) => {
      const next = prev.map((m) =>
        m.id === msgId
          ? {
              ...m,
              text: updatedText,
              uncertain: false,
              edited: true,
            }
          : m
      );
      transcriptRef.current = next;
      return next;
    });
  };

  const handleEndSession = async () => {
    setEvaluating(true);
    setErrorBanner(null);
    turnAbortRef.current?.abort();
    sttSegmentQueueRef.current = [];
    cancelPendingAiTriggerTimer();
    if (pauseTimerRef.current) {
      window.clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }
    stopMicStt(true);
    stopStudentAudio();
    stopCamera();
    stopScreenShare();
    stopLiveVoice();
    lockedTargetStudentIdRef.current = null;

    try {
      const res = await fetch('/api/evaluation/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: config.topic,
          subject: config.subject,
          difficulty: config.difficulty,
          language: 'English',
          durationSeconds: Math.max(elapsedSeconds, 1),
          transcript,
          studentStates: students.map((s) => ({
            id: s.id,
            name: s.name,
            understanding: s.understanding,
            reaction: s.reaction,
          })),
          codeSnapshot: shareContext ? code : '',
          codeOutput: shareContext ? codeOutput : '',
          cameraCheck: shareCameraFraming ? cameraObservation : null,
          contextConsent: shareContext,
        }),
      });
      const report: EvaluationReport = await res.json();
      if (!res.ok) throw new Error((report as any).error || 'Evaluation failed.');

      const record: TeachingSessionRecord = {
        id: `sess_${Date.now()}`,
        createdAt: new Date().toISOString(),
        isDemo: false,
        config,
        durationSeconds: Math.max(elapsedSeconds, 1),
        transcript,
        studentFinalStates: students.map((s) => ({
          id: s.id,
          name: s.name,
          understanding: s.understanding,
          reaction: s.reaction,
        })),
        codeSnapshot: shareContext ? code : undefined,
        codeOutput: shareContext ? codeOutput : undefined,
        report,
      };
      onSessionComplete(record);
    } catch (err: any) {
      setErrorBanner(err.message || 'Could not generate evaluation report. Please try ending again.');
      setEvaluating(false);
    }
  };

  const handlePdfUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    setPdfUrl(URL.createObjectURL(file));
    setPdfName(file.name);
  };

  if (evaluating) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center p-8 text-center space-y-4">
        <Loader2 className="w-10 h-10 text-indigo-600 animate-spin" />
        <h2 className="font-display font-bold text-xl text-slate-900 dark:text-slate-100">
          Generating Evidence-Based Evaluation
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md">
          Gemini is scoring your actual session transcript across Communication (25%), Concept Accuracy (35%), Explanation Clarity (20%), and Engagement (20%).
        </p>
      </div>
    );
  }

  return (
    <div className="h-[calc(100vh-4rem)] flex flex-col overflow-hidden bg-slate-50 dark:bg-slate-950">
      {/* Compact Session Bar */}
      <div className="px-4 py-2.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="min-w-0">
            <div className="font-display font-semibold text-sm text-slate-900 dark:text-slate-100 truncate">
              {config.topic}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {config.subject} · {config.difficulty}
            </div>
          </div>
          <div className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 font-mono tabular-nums text-xs font-semibold text-slate-800 dark:text-slate-200">
            {formatTimeMMSS(remainingSeconds)}
          </div>
          {/* Visible Interaction / Active Transcription Engine Status Indicator (never silent fallback) */}
          <div
            title={
              interactionMode === 'mic'
                ? micErrorDetail ||
                  (sttEngineStatus.fallbackActive && sttEngineStatus.fallbackReason
                    ? `Fallback active (${sttEngineStatus.fallbackCount}x): ${sttEngineStatus.fallbackReason}`
                    : `${
                        sttEngineStatus.activeEngine === 'cloud-speech-v2'
                          ? 'Cloud Speech V2'
                          : sttEngineStatus.activeEngine === 'gemini-transcribe'
                          ? 'Gemini Audio STT'
                          : 'Browser STT'
                      } active`)
                : 'Text Mode active — type explanations below and AI students reply'
            }
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium border whitespace-nowrap ${
              interactionMode === 'mic' && sttEngineStatus.fallbackActive
                ? 'bg-amber-50 border-amber-300 text-amber-800 dark:bg-amber-950/40 dark:border-amber-700 dark:text-amber-200'
                : interactionMode === 'mic' && micStatus === 'listening'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-300'
                : interactionMode === 'mic' && micStatus === 'processing'
                ? 'bg-indigo-50 border-indigo-200 text-indigo-800 dark:bg-indigo-950/40 dark:border-indigo-800 dark:text-indigo-300'
                : interactionMode === 'mic' && micStatus === 'unavailable'
                ? 'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-300'
                : 'bg-slate-100 border-slate-200 text-slate-600 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                interactionMode === 'mic' && sttEngineStatus.fallbackActive
                  ? 'bg-amber-500'
                  : interactionMode === 'mic' && micStatus === 'listening'
                  ? 'bg-emerald-500 animate-pulse'
                  : interactionMode === 'mic' && micStatus === 'processing'
                  ? 'bg-indigo-500 animate-pulse'
                  : interactionMode === 'mic' && micStatus === 'unavailable'
                  ? 'bg-amber-500'
                  : 'bg-slate-400'
              }`}
            />
            <span>
              {interactionMode === 'text'
                ? 'Text mode'
                : micStatus === 'unavailable'
                ? 'Mic unavailable'
                : micStatus === 'muted'
                ? 'Mic muted'
                : `${
                    sttEngineStatus.fallbackActive
                      ? 'Fallback: Browser STT'
                      : sttEngineStatus.activeEngine === 'cloud-speech-v2'
                      ? 'Cloud Speech V2'
                      : sttEngineStatus.activeEngine === 'gemini-transcribe'
                      ? 'Gemini Audio STT'
                      : 'Browser STT'
                  }${
                    micStatus === 'processing'
                      ? ' · Transcribing'
                      : sttEngineStatus.lastLatencyMs && !sttEngineStatus.fallbackActive
                      ? ` · ${sttEngineStatus.lastLatencyMs}ms`
                      : ''
                  }`}
            </span>
          </div>
        </div>

        <div className="flex items-center flex-wrap gap-2">
          {/* Switchable Interaction Mode: Text Mode | Microphone Mode (STT -> text replies) */}
          <div
            role="group"
            aria-label="Classroom interaction mode"
            className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 p-0.5"
          >
            <button
              type="button"
              onClick={() => switchInteractionMode('text')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                interactionMode === 'text'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Text Mode
            </button>
            <button
              type="button"
              disabled={!MIC_STT_ENABLED}
              onClick={() => switchInteractionMode('mic')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                interactionMode === 'mic'
                  ? 'bg-teal-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Mic className="w-3 h-3" />
              Microphone Mode
            </button>
          </div>

          {interactionMode === 'mic' && (
            <button
              type="button"
              onClick={toggleMicMute}
              title={
                micStatus === 'listening' || micStatus === 'processing'
                  ? 'Mute microphone'
                  : 'Resume microphone listening'
              }
              className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap ${
                micStatus === 'listening' || micStatus === 'processing'
                  ? 'bg-teal-50 border-teal-300 text-teal-800 dark:bg-teal-950/50 dark:border-teal-700 dark:text-teal-200'
                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {micStatus === 'listening' || micStatus === 'processing' ? (
                <>
                  <Mic className="w-3.5 h-3.5" />
                  Mute
                </>
              ) : (
                <>
                  <MicOff className="w-3.5 h-3.5" />
                  {micStatus === 'unavailable' ? 'Retry Mic' : 'Unmute'}
                </>
              )}
            </button>
          )}

          {/* Dormant Gemini Live API indicator (kept visibly disabled) */}
          <button
            type="button"
            disabled
            title="Gemini Live API remains disabled — continuous STT + automatic student audio playback run without Live API"
            className="px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-slate-400 dark:text-slate-500 cursor-not-allowed whitespace-nowrap"
          >
            Live API Off
          </button>

          <button
            type="button"
            disabled={!STUDENT_TTS_ENABLED}
            onClick={() => {
              if (!STUDENT_TTS_ENABLED) return;
              if (voiceOutputEnabled) stopStudentAudio();
              setVoiceOutputEnabled((v) => !v);
            }}
            title={
              !STUDENT_TTS_ENABLED
                ? 'Student audio playback is disabled'
                : voiceOutputEnabled
                ? 'Audio On — students speak their exact displayed reply automatically (click to mute)'
                : 'Audio Off — click to enable automatic student voice replies'
            }
            className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap ${
              !STUDENT_TTS_ENABLED
                ? 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-slate-400 dark:text-slate-500 cursor-not-allowed'
                : voiceOutputEnabled
                ? 'border-indigo-300 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:border-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/40'
                : 'border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40'
            }`}
          >
            {voiceOutputEnabled && STUDENT_TTS_ENABLED ? (
              <Volume2 className="w-3.5 h-3.5" />
            ) : (
              <VolumeX className="w-3.5 h-3.5" />
            )}
            {!STUDENT_TTS_ENABLED ? 'Audio Off' : voiceOutputEnabled ? 'Audio On' : 'Audio Off'}
          </button>

          <button
            type="button"
            onClick={toggleCamera}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors ${
              cameraOn
                ? 'bg-indigo-50 border-indigo-300 text-indigo-700 dark:bg-indigo-950/50 dark:border-indigo-700 dark:text-indigo-300'
                : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {cameraOn ? <Camera className="w-3.5 h-3.5" /> : <CameraOff className="w-3.5 h-3.5" />}
            Camera
          </button>

          <button
            type="button"
            onClick={toggleScreenShare}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors ${
              screenOn
                ? 'bg-indigo-50 border-indigo-300 text-indigo-700 dark:bg-indigo-950/50 dark:border-indigo-700 dark:text-indigo-300'
                : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <MonitorUp className="w-3.5 h-3.5" />
            {screenOn ? 'Stop Share' : 'Share Screen'}
          </button>

          <button
            type="button"
            onClick={() => {
              stopMicStt(true);
              stopStudentAudio();
              stopCamera();
              stopScreenShare();
              stopLiveVoice();
              onExit();
            }}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
          >
            Cancel
          </button>

          <button
            type="button"
            onClick={handleEndSession}
            className="px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Square className="w-3 h-3 fill-current" />
            End & Evaluate
          </button>
        </div>
      </div>

      {errorBanner && (
        <div className="px-4 py-2 bg-red-50 dark:bg-red-950/50 border-b border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2 shrink-0">
          <span className="flex items-center gap-1.5">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {errorBanner}
          </span>
          <button onClick={() => setErrorBanner(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Main Split Stage */}
      <div className="flex-1 min-h-0 grid lg:grid-cols-12 gap-4 p-4 overflow-y-auto lg:overflow-hidden">
        {/* Left/Center Teaching Stage (7 cols) */}
        <div className="lg:col-span-7 xl:col-span-8 flex flex-col gap-3 min-h-[420px] lg:min-h-0">
          {/* Student Cards Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 shrink-0">
            {students.map((st) => {
              const isSpeaking = activeSpeakerId === st.id;
              const isLoadingAudio = loadingVoiceId === st.id;
              return (
                <div
                  key={st.id}
                  className={`p-3 rounded-xl border bg-white dark:bg-slate-900 transition-colors flex flex-col gap-2 ${
                    isSpeaking
                      ? 'border-indigo-600 dark:border-indigo-400 ring-2 ring-indigo-500/30'
                      : st.handRaised
                      ? 'border-amber-400 dark:border-amber-500 ring-1 ring-amber-400/40'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <img
                      src={st.avatarUrl}
                      alt={st.name}
                      referrerPolicy="no-referrer"
                      className={`w-10 h-10 rounded-lg object-cover shrink-0 bg-slate-100 dark:bg-slate-800 transition-all ${
                        isSpeaking ? 'ring-2 ring-indigo-600 dark:ring-indigo-400' : ''
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {st.name}
                        </span>
                        {isSpeaking ? (
                          <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 shrink-0">
                            {isLoadingAudio ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Volume2 className="w-3.5 h-3.5" />
                            )}
                            Speaking
                          </span>
                        ) : st.handRaised ? (
                          <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-400 shrink-0">
                            <Hand className="w-3.5 h-3.5" /> Hand
                          </span>
                        ) : LIVE_VOICE_ENABLED ? (
                          <button
                            type="button"
                            onClick={() => previewStudentVoice(st)}
                            title={`Test ${st.name}'s voice (${st.voiceLabel})`}
                            aria-label={`Test ${st.name}'s voice`}
                            className="p-0.5 text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors"
                          >
                            <Volume2 className="w-3.5 h-3.5" />
                          </button>
                        ) : null}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {st.handRaised && st.handRaiseReason
                          ? st.handRaiseReason
                          : `${REACTION_LABELS[st.reaction]} · ${st.role}`}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex-1 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-teal-600 transition-all duration-300"
                        style={{ width: `${st.understanding}%` }}
                      />
                    </div>
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {st.understanding}%
                    </span>
                    <button
                      type="button"
                      onClick={() => allowStudentToSpeak(st)}
                      className={`font-medium hover:underline whitespace-nowrap ${
                        st.handRaised
                          ? 'text-amber-700 dark:text-amber-400 font-semibold'
                          : 'text-indigo-600 dark:text-indigo-400'
                      }`}
                    >
                      {st.handRaised ? 'Let speak' : 'Call on'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Tool Switcher & AI Context Consent */}
          <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800">
              {(
                [
                  { id: 'whiteboard', label: 'Whiteboard', icon: PenTool },
                  { id: 'code', label: 'Python Lab', icon: Code2 },
                  { id: 'slides', label: 'PDF Slides', icon: FileText },
                  { id: 'screen', label: 'Screen', icon: MonitorUp },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTool(id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                    activeTool === id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              ))}
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={shareContext}
                onChange={(e) => setShareContext(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <Eye className="w-3.5 h-3.5" />
              Share board & code with AI
            </label>
          </div>

          {/* Active Teaching Surface */}
          <div className="flex-1 min-h-[280px] relative">
            {activeTool === 'whiteboard' && <WhiteboardCanvas ref={whiteboardRef} />}
            {activeTool === 'code' && (
              <PythonSandbox
                code={code}
                onChangeCode={setCode}
                output={codeOutput}
                onOutputChange={setCodeOutput}
                starterCode={starterCode}
              />
            )}
            {activeTool === 'slides' && (
              <div className="h-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                    {pdfName || 'Upload PDF presentation slides'}
                  </div>
                  <label className="px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    Choose PDF
                    <input type="file" accept="application/pdf" onChange={handlePdfUpload} className="hidden" />
                  </label>
                </div>
                {pdfUrl ? (
                  <iframe
                    src={pdfUrl}
                    title="Uploaded PDF Slides"
                    className="flex-1 w-full min-h-[220px] rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100"
                  />
                ) : (
                  <div className="flex-1 min-h-[220px] border border-dashed border-slate-300 dark:border-slate-700 rounded-lg flex flex-col items-center justify-center p-6 text-center text-sm text-slate-500">
                    <FileText className="w-8 h-8 mb-2 text-slate-400" />
                    <p>Upload any lecture PDF to present side-by-side while teaching AI students.</p>
                  </div>
                )}
                <input
                  type="text"
                  value={pdfNote}
                  onChange={(e) => setPdfNote(e.target.value)}
                  placeholder="Optional note about the current slide (shared with AI when consent is on)"
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            )}
            {activeTool === 'screen' && (
              <div className="h-full bg-slate-950 rounded-xl border border-slate-800 flex items-center justify-center overflow-hidden">
                {screenOn ? (
                  <video ref={screenRef} autoPlay playsInline className="w-full h-full object-contain" />
                ) : (
                  <div className="text-center p-6 space-y-3">
                    <MonitorUp className="w-8 h-8 text-slate-500 mx-auto" />
                    <p className="text-sm text-slate-300">Share your screen, IDE, or slides directly into the classroom.</p>
                    <button
                      type="button"
                      onClick={toggleScreenShare}
                      className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium"
                    >
                      Start Screen Share
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Side: Camera Preview + Live Transcript + Input (5 cols) */}
        <div className="lg:col-span-5 xl:col-span-4 flex flex-col gap-3 min-h-[380px] lg:min-h-0">
          {/* Teacher Camera Strip */}
          {cameraOn && (
            <div className="bg-slate-900 rounded-xl border border-slate-800 overflow-hidden shrink-0">
              <div className="relative h-36 bg-slate-950">
                <video
                  ref={videoRef}
                  autoPlay
                  muted
                  playsInline
                  className="w-full h-full object-cover scale-x-[-1]"
                />
                <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-white bg-slate-950/70 px-2 py-0.5 rounded">
                    Teacher Preview
                  </span>
                  {shareCameraFraming && (
                    <button
                      type="button"
                      onClick={captureCameraFramingCheck}
                      className="text-[11px] font-medium text-teal-200 bg-slate-950/80 hover:bg-slate-900 px-2 py-0.5 rounded"
                    >
                      Check framing
                    </button>
                  )}
                </div>
              </div>
              {cameraObservation && (
                <div className="px-3 py-2 text-[11px] text-slate-300 bg-slate-900 border-t border-slate-800 space-y-0.5">
                  <div className="flex items-center gap-1 text-teal-400 font-medium">
                    <CheckCircle2 className="w-3 h-3" /> Observable framing note
                  </div>
                  <div>{cameraObservation.framing} · {cameraObservation.lighting}</div>
                </div>
              )}
            </div>
          )}

          {/* Transcript Panel */}
          <div className="flex-1 min-h-[240px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Live Transcript & Captions
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {transcript.filter((m) => m.speakerRole === 'teacher').length} teacher turns
              </span>
            </div>

            {(liveCaption || (interactionMode === 'mic' && sttBufferPreview)) && (
              <div className="px-3 py-2 bg-teal-50 dark:bg-teal-950/40 border-b border-teal-200 dark:border-teal-900 text-xs text-teal-900 dark:text-teal-200 shrink-0 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Mic className="w-3.5 h-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
                  <span className="truncate italic">
                    {liveCaption || sttBufferPreview}
                  </span>
                </div>
                {interactionMode === 'mic' && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => flushSttUtterance(true)}
                      className="px-2 py-0.5 rounded bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-medium transition-colors"
                    >
                      Finalize
                    </button>
                    <button
                      type="button"
                      onClick={discardSttBuffer}
                      className="px-2 py-0.5 rounded border border-teal-300 dark:border-teal-700 text-teal-800 dark:text-teal-200 text-[11px] font-medium hover:bg-teal-100 dark:hover:bg-teal-900/40 transition-colors"
                    >
                      Clear
                    </button>
                  </div>
                )}
              </div>
            )}

            {interactionMode === 'mic' && sttEngineStatus.fallbackActive && sttEngineStatus.fallbackReason && (
              <div className="px-3 py-1.5 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900 text-[11px] text-amber-800 dark:text-amber-300 shrink-0 flex items-center justify-between gap-2">
                <span className="truncate">
                  Using Browser STT fallback ({sttEngineStatus.fallbackReason}). Verify or edit uncertain lines.
                </span>
              </div>
            )}

            {pendingLectureCount > 0 && !sending && (
              <div className="px-3 py-1.5 bg-indigo-50/70 dark:bg-indigo-950/30 border-b border-indigo-200/70 dark:border-indigo-900/60 text-[11px] text-indigo-800 dark:text-indigo-200 shrink-0 flex items-center justify-between gap-2">
                <span className="truncate">
                  {aiTriggerNote || `${pendingLectureCount} lecture segment(s) added — keep lecturing or invite students`}
                </span>
                <button
                  type="button"
                  onClick={() => void flushAccumulatedLectureToStudents(false)}
                  className="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium inline-flex items-center gap-1 shrink-0 transition-colors"
                >
                  <Sparkles className="w-3 h-3" />
                  Ask Class
                </button>
              </div>
            )}

            {STUDENT_TTS_ENABLED && voiceOutputEnabled && voiceLimitationNote && (
              <div className="px-3 py-1.5 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200/80 dark:border-amber-900/60 text-[11px] text-amber-800 dark:text-amber-300 shrink-0">
                {voiceLimitationNote}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
              {transcript.map((m) => (
                <div
                  key={m.id}
                  className={`flex flex-col ${
                    m.speakerRole === 'teacher'
                      ? 'items-end'
                      : m.speakerRole === 'system'
                      ? 'items-center'
                      : 'items-start'
                  }`}
                >
                  {m.speakerRole === 'system' ? (
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 text-center max-w-xs py-1">
                      {m.text}
                    </div>
                  ) : (
                    <div
                      className={`max-w-[90%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed ${
                        m.speakerRole === 'teacher'
                          ? m.uncertain
                            ? 'bg-indigo-700 text-white ring-1 ring-amber-400/80'
                            : 'bg-indigo-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      <div
                        className={`text-[11px] mb-0.5 flex items-center justify-between gap-3 ${
                          m.speakerRole === 'teacher'
                            ? 'text-indigo-100'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        <div className="flex items-center flex-wrap gap-1.5">
                          <span className="font-semibold">{m.speakerName}</span>
                          <span>·</span>
                          <span className="font-mono tabular-nums">{m.timestampLabel}</span>
                          {m.speakerRole === 'teacher' && m.inputSource === 'mic' && (
                            <span
                              title={
                                m.transcriptionEngine === 'browser-stt'
                                  ? 'Transcribed via Browser STT fallback'
                                  : m.transcriptionEngine === 'cloud-speech-v2'
                                  ? 'Transcribed via Cloud Speech V2'
                                  : 'Transcribed via Gemini Audio STT'
                              }
                              className="inline-flex items-center gap-0.5 text-[10px] opacity-90"
                            >
                              · <Mic className="w-2.5 h-2.5" />
                              {m.transcriptionEngine === 'browser-stt'
                                ? 'Fallback'
                                : m.transcriptionEngine === 'cloud-speech-v2'
                                ? 'Cloud STT'
                                : 'Audio STT'}
                            </span>
                          )}
                          {m.edited && <span className="text-[10px] opacity-80">(edited)</span>}
                          {m.uncertain && (
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-400/20 text-amber-200 font-medium">
                              Uncertain
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          {m.speakerRole === 'teacher' && editingMsgId !== m.id && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingMsgId(m.id);
                                setEditingDraft(m.text);
                              }}
                              aria-label="Edit transcript message"
                              title="Edit transcript message"
                              className="p-0.5 text-indigo-100/80 hover:text-white transition-colors"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                          )}
                          {STUDENT_TTS_ENABLED && m.speakerRole === 'student' && (
                            <button
                              type="button"
                              onClick={() => speakStudentLine(m.speakerId, m.text, true)}
                              aria-label={`Play ${m.speakerName}'s voice`}
                              title={`Replay exact message in ${m.speakerName}'s voice`}
                              className="p-0.5 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors"
                            >
                              <Volume2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      {editingMsgId === m.id ? (
                        <div className="mt-1 space-y-1.5">
                          <textarea
                            value={editingDraft}
                            onChange={(e) => setEditingDraft(e.target.value)}
                            rows={2}
                            className="w-full rounded-md bg-white text-slate-900 px-2.5 py-1.5 text-xs outline-none focus:ring-2 focus:ring-amber-300"
                          />
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingMsgId(null);
                                setEditingDraft('');
                              }}
                              className="px-2 py-0.5 rounded bg-indigo-500/50 hover:bg-indigo-500 text-white text-[11px] inline-flex items-center gap-0.5"
                            >
                              <X className="w-3 h-3" /> Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => saveEditedTranscriptMessage(m.id)}
                              className="px-2 py-0.5 rounded bg-white text-indigo-700 font-semibold text-[11px] inline-flex items-center gap-0.5"
                            >
                              <Check className="w-3 h-3" /> Save
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div>{m.text}</div>
                      )}
                    </div>
                  )}
                </div>
              ))}
              {sending && (
                <div className="text-xs text-slate-500 dark:text-slate-400 inline-flex items-center gap-1.5 pl-1">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Students are thinking…
                </div>
              )}
              <div ref={transcriptEndRef} />
            </div>

            {teacherTip && (
              <div className="px-3.5 py-2 bg-indigo-50/80 dark:bg-indigo-950/40 border-t border-indigo-100 dark:border-indigo-900/60 text-xs text-indigo-900 dark:text-indigo-200 shrink-0">
                <strong>Coach note:</strong> {teacherTip}
              </div>
            )}

            {/* Teacher Input */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendTeacherTurn(undefined, undefined, false, 'text');
              }}
              className="p-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 shrink-0"
            >
              <div className="flex items-end gap-2">
                <textarea
                  value={teacherInput}
                  onChange={(e) => setTeacherInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      sendTeacherTurn(undefined, undefined, false, 'text');
                    }
                  }}
                  rows={2}
                  placeholder={
                    interactionMode === 'mic'
                      ? 'Microphone Mode active — speak naturally in English, or type a message here…'
                      : 'Explain a concept, ask a question, or address Zahid, Sara, or Ahmed… (Enter to send)'
                  }
                  className="flex-1 resize-none px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <button
                  type="submit"
                  disabled={sending || !teacherInput.trim()}
                  aria-label="Send explanation"
                  className="p-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white transition-colors shrink-0"
                >
                  <Send className="w-4 h-4" />
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
};

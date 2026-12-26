import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Users,
  Hand,
  Send,
  Play,
  Pause,
  RotateCcw,
  Sparkles,
  LogOut,
  MonitorUp,
  Presentation,
  PenTool,
  Copy,
  Check,
  Mic,
  MicOff,
  Video,
  VideoOff,
  Loader2,
  AlertCircle,
  WifiOff,
  ChevronLeft,
  ChevronRight,
  Plus,
  Volume2,
  VolumeX,
  Radio,
  RadioTower,
} from 'lucide-react';
import { formatTimeMMSS, PREDEFINED_TOPICS } from '../types';
import { WhiteboardCanvas } from './WhiteboardCanvas';

interface PeerParticipant {
  clientId: string;
  name: string;
  role: 'teacher' | 'student';
  handRaised: boolean;
  joinedAt: number;
}

interface PeerChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  senderRole: 'teacher' | 'student' | 'ai-instructor' | 'system';
  text: string;
  timestamp: number;
  timeLabel: string;
}

interface PeerSlide {
  title: string;
  content: string;
}

interface RoomState {
  code: string;
  topic: string;
  subject: string;
  durationMinutes: number;
  timerRunning: boolean;
  timerEndsAt: number | null;
  remainingSeconds: number;
  currentPresenterId: string | null;
  presenterQueue: string[];
  slideIndex: number;
  slides: PeerSlide[];
  slideTitle: string;
  slideContent: string;
  participants: PeerParticipant[];
  participantCount?: number;
  messages: PeerChatMessage[];
  whiteboardOps: any[];
  revision?: number;
  serverTime?: number;
}

type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error';
type RtcMeshStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting';

interface RealPeerClassroomViewProps {
  defaultName: string;
}

interface PeerMediaState {
  audio: boolean;
  video: boolean;
  screen: boolean;
  screenTrackId?: string;
  cameraTrackId?: string;
}

interface RemotePeerEntry {
  peerId: string;
  pc: RTCPeerConnection;
  isPolite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  iceCandidateQueue: RTCIceCandidateInit[];
}

interface RemoteStreams {
  audioTrack?: MediaStreamTrack;
  audioStream?: MediaStream;
  cameraTrack?: MediaStreamTrack;
  cameraStream?: MediaStream;
  screenTrack?: MediaStreamTrack;
  screenStream?: MediaStream;
}

function getTabClientId(): string {
  try {
    const key = 'teachrelay_peer_tab_client_id';
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `p_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`
        : `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem(key, generated);
    return generated;
  } catch {
    return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

function normalizeClientRoomCode(raw: string): string {
  return raw
    .trim()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 16);
}

// Subcomponent: Remote Audio Player with autoplay rejection catch
const RemoteAudioPlayer: React.FC<{
  stream?: MediaStream;
  onAutoplayBlocked?: () => void;
}> = ({ stream, onAutoplayBlocked }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (el && stream) {
      el.srcObject = stream;
      el.play().catch((err: any) => {
        if (err.name === 'NotAllowedError') {
          onAutoplayBlocked?.();
        }
      });
    }
  }, [stream, onAutoplayBlocked]);

  return <audio ref={audioRef} autoPlay playsInline />;
};

// Subcomponent: Remote Video Player
const RemoteVideoPlayer: React.FC<{
  stream?: MediaStream;
  className?: string;
}> = ({ stream, className }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (el && stream) {
      el.srcObject = stream;
      el.play().catch(() => {});
    }
  }, [stream]);

  return (
    <video
      ref={videoRef}
      autoPlay
      playsInline
      muted
      className={className || 'w-full h-full object-cover rounded-lg bg-slate-950'}
    />
  );
};

export const RealPeerClassroomView: React.FC<RealPeerClassroomViewProps> = ({ defaultName }) => {
  const [name, setName] = useState(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('name');
      if (q) return q;
    } catch {}
    return defaultName || 'Participant';
  });
  const [role, setRole] = useState<'teacher' | 'student'>(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('role');
      if (q === 'teacher' || q === 'student') return q;
    } catch {}
    return 'teacher';
  });
  const [roomCodeInput, setRoomCodeInput] = useState(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('room');
      if (q) return q.toUpperCase();
    } catch {}
    return 'CS-2026';
  });
  const [topicInput, setTopicInput] = useState(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('topic');
      if (q) return q;
    } catch {}
    return 'Loops';
  });
  const [openRooms, setOpenRooms] = useState<Array<{ code: string; topic: string; participantCount: number }>>([]);

  const [joined, setJoined] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('disconnected');
  const [transportMode, setTransportMode] = useState<'websocket' | 'sse-http'>('websocket');
  const [myClientId, setMyClientId] = useState<string | null>(null);
  const [room, setRoom] = useState<RoomState | null>(null);
  const [displaySeconds, setDisplaySeconds] = useState(15 * 60);

  // Local slide draft state to prevent cursor jumps while typing
  const [slideTitleDraft, setSlideTitleDraft] = useState('');
  const [slideContentDraft, setSlideContentDraft] = useState('');

  const [chatInput, setChatInput] = useState('');
  const [stageTab, setStageTab] = useState<'slides' | 'whiteboard' | 'screen'>('slides');
  const [aiBusy, setAiBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeBanner, setNoticeBanner] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  // WebRTC Mesh State
  const [rtcMeshStatus, setRtcMeshStatus] = useState<RtcMeshStatus>('idle');
  const [iceServersConfig, setIceServersConfig] = useState<RTCIceServer[]>([
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun2.l.google.com:19302'] },
  ]);
  const [remoteMediaStates, setRemoteMediaStates] = useState<Record<string, PeerMediaState>>({});
  const [remoteStreams, setRemoteStreams] = useState<Record<string, RemoteStreams>>({});
  const [remoteScreenSharerId, setRemoteScreenSharerId] = useState<string | null>(null);

  // Local media (audio/video/screen)
  const [localAudioOn, setLocalAudioOn] = useState(false);
  const [localVideoOn, setLocalVideoOn] = useState(false);
  const [screenOn, setScreenOn] = useState(false);

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenRef = useRef<HTMLVideoElement | null>(null);
  const localAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  const localVideoTrackRef = useRef<MediaStreamTrack | null>(null);
  const localScreenTrackRef = useRef<MediaStreamTrack | null>(null);
  const localScreenStreamRef = useRef<MediaStream | null>(null);

  // WebRTC Peer Connections Map
  const peerConnectionsRef = useRef<Map<string, RemotePeerEntry>>(new Map());
  const iceServersRef = useRef<RTCIceServer[]>(iceServersConfig);
  const remoteMediaStatesRef = useRef<Record<string, PeerMediaState>>({});
  const remoteStreamsRef = useRef<Record<string, RemoteStreams>>({});
  const remoteScreenSharerIdRef = useRef<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const sseRef = useRef<EventSource | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const shouldStayJoinedRef = useRef(false);
  const activeJoinRef = useRef<{
    roomCode: string;
    name: string;
    role: 'teacher' | 'student';
    topic: string;
  } | null>(null);
  const myClientIdRef = useRef<string | null>(null);
  const sessionTokenRef = useRef<string | null>(null);
  const transportModeRef = useRef<'websocket' | 'sse-http'>('websocket');
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const ackTimerRef = useRef<number | null>(null);
  const heartbeatTimerRef = useRef<number | null>(null);
  const pendingOutboxRef = useRef<any[]>([]);
  const serverClockOffsetRef = useRef(0);
  const lastRevisionRef = useRef(0);
  const slideSeqRef = useRef(0);
  const slideSyncDebounceRef = useRef<number | null>(null);
  const lastLocalSlideEditAtRef = useRef(0);

  // Sync refs with state
  useEffect(() => {
    iceServersRef.current = iceServersConfig;
  }, [iceServersConfig]);

  useEffect(() => {
    remoteMediaStatesRef.current = remoteMediaStates;
  }, [remoteMediaStates]);

  useEffect(() => {
    remoteStreamsRef.current = remoteStreams;
  }, [remoteStreams]);

  useEffect(() => {
    remoteScreenSharerIdRef.current = remoteScreenSharerId;
  }, [remoteScreenSharerId]);

  useEffect(() => {
    (window as any).__teachrelay_webrtc_debug__ = {
      getMyClientId: () => myClientIdRef.current,
      getPeerConnections: () =>
        Array.from(peerConnectionsRef.current.entries()).map(([id, entry]) => ({
          peerId: id,
          connectionState: entry.pc.connectionState,
          iceConnectionState: entry.pc.iceConnectionState,
          signalingState: entry.pc.signalingState,
          senders: entry.pc.getSenders().map((s) => ({
            kind: s.track?.kind,
            enabled: s.track?.enabled,
            id: s.track?.id,
          })),
          receivers: entry.pc.getReceivers().map((r) => ({
            kind: r.track?.kind,
            enabled: r.track?.enabled,
            id: r.track?.id,
          })),
        })),
      getLocalMedia: () => ({
        audioOn: localAudioOn,
        videoOn: localVideoOn,
        screenOn: screenOn,
        audioTrackId: localAudioTrackRef.current?.id,
        videoTrackId: localVideoTrackRef.current?.id,
        screenTrackId: localScreenTrackRef.current?.id,
      }),
      getRemoteStreams: () => remoteStreamsRef.current,
      getRemoteMediaStates: () => remoteMediaStatesRef.current,
    };
    return () => {
      delete (window as any).__teachrelay_webrtc_debug__;
    };
  }, [localAudioOn, localVideoOn, screenOn]);

  const clearTimers = () => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (ackTimerRef.current !== null) {
      window.clearTimeout(ackTimerRef.current);
      ackTimerRef.current = null;
    }
    if (heartbeatTimerRef.current !== null) {
      window.clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    if (slideSyncDebounceRef.current !== null) {
      window.clearTimeout(slideSyncDebounceRef.current);
      slideSyncDebounceRef.current = null;
    }
  };

  const closeActiveTransport = () => {
    if (wsRef.current) {
      try {
        wsRef.current.onopen = null;
        wsRef.current.onmessage = null;
        wsRef.current.onclose = null;
        wsRef.current.onerror = null;
        wsRef.current.close();
      } catch {}
      wsRef.current = null;
    }
    if (sseRef.current) {
      try {
        sseRef.current.close();
      } catch {}
      sseRef.current = null;
    }
  };

  // Fetch ICE server configuration from server
  useEffect(() => {
    const fetchIceServers = async () => {
      try {
        const res = await fetch('/api/webrtc/ice-servers');
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
            setIceServersConfig(data.iceServers);
          }
        }
      } catch {}
    };
    fetchIceServers();
  }, []);

  const loadOpenRooms = useCallback(async () => {
    try {
      const res = await fetch('/api/peer/rooms');
      if (res.ok) {
        const data = await res.json();
        setOpenRooms(data.rooms || []);
      }
    } catch {}
  }, []);

  useEffect(() => {
    loadOpenRooms();
    const timer = window.setInterval(loadOpenRooms, 10000);
    return () => window.clearInterval(timer);
  }, [loadOpenRooms]);

  // Synchronized drift-free timer ticker
  useEffect(() => {
    if (!room) return;
    const computeRemaining = () => {
      if (room.timerRunning && room.timerEndsAt) {
        const serverNowApprox = Date.now() + serverClockOffsetRef.current;
        return Math.max(0, Math.round((room.timerEndsAt - serverNowApprox) / 1000));
      }
      return room.remainingSeconds;
    };
    setDisplaySeconds(computeRemaining());
    if (!room.timerRunning) return;
    const id = window.setInterval(() => {
      setDisplaySeconds(computeRemaining());
    }, 500);
    return () => window.clearInterval(id);
  }, [room?.remainingSeconds, room?.timerRunning, room?.timerEndsAt]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [room?.messages.length]);

  const sendWs = useCallback((payload: any) => {
    if (transportModeRef.current === 'sse-http') {
      const joinInfo = activeJoinRef.current;
      const cid = myClientIdRef.current;
      if (joinInfo && cid) {
        void fetch(`/api/peer/rooms/${encodeURIComponent(joinInfo.roomCode)}/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, clientId: cid }),
        }).catch(() => {});
        return;
      }
    }

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    } else if (shouldStayJoinedRef.current && payload.type !== 'ping' && payload.type !== 'leave') {
      pendingOutboxRef.current.push(payload);
    }
  }, []);

  const flushPendingOutbox = useCallback(() => {
    if (pendingOutboxRef.current.length === 0) return;
    const items = [...pendingOutboxRef.current];
    pendingOutboxRef.current = [];
    for (const item of items) {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify(item));
      } else if (transportModeRef.current === 'sse-http' && activeJoinRef.current && myClientIdRef.current) {
        void fetch(`/api/peer/rooms/${encodeURIComponent(activeJoinRef.current.roomCode)}/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...item, clientId: myClientIdRef.current }),
        }).catch(() => {});
      }
    }
  }, []);

  // Update overall WebRTC mesh status based on peer connections
  const updateRtcMeshStatus = useCallback(() => {
    const pcs = Array.from(peerConnectionsRef.current.values());
    if (pcs.length === 0) {
      setRtcMeshStatus('idle');
      return;
    }
    const states = pcs.map((e) => e.pc.connectionState);
    if (states.every((s) => s === 'connected')) {
      setRtcMeshStatus('connected');
    } else if (states.some((s) => s === 'connecting' || s === 'new')) {
      setRtcMeshStatus('connecting');
    } else if (states.some((s) => s === 'disconnected' || s === 'failed')) {
      setRtcMeshStatus('reconnecting');
    } else {
      setRtcMeshStatus('idle');
    }
  }, []);

  // Handle incoming remote track from peer
  const handleRemoteTrack = useCallback((peerId: string, track: MediaStreamTrack, stream: MediaStream) => {
    if (track.kind === 'audio') {
      const audioStream = new MediaStream([track]);
      setRemoteStreams((prev) => ({
        ...prev,
        [peerId]: {
          ...prev[peerId],
          audioTrack: track,
          audioStream,
        },
      }));
    } else if (track.kind === 'video') {
      const mediaState = remoteMediaStatesRef.current[peerId];
      const isScreen = Boolean(
        (mediaState?.screen && mediaState?.screenTrackId === track.id) ||
        (mediaState?.screen && remoteStreamsRef.current[peerId]?.cameraTrack && remoteStreamsRef.current[peerId]?.cameraTrack?.id !== track.id)
      );

      const videoStream = new MediaStream([track]);
      if (isScreen) {
        setRemoteStreams((prev) => ({
          ...prev,
          [peerId]: {
            ...prev[peerId],
            screenTrack: track,
            screenStream: videoStream,
          },
        }));
        setRemoteScreenSharerId(peerId);
        setStageTab('screen');
      } else {
        setRemoteStreams((prev) => ({
          ...prev,
          [peerId]: {
            ...prev[peerId],
            cameraTrack: track,
            cameraStream: videoStream,
          },
        }));
      }
    }

    track.onended = () => {
      setRemoteStreams((prev) => {
        const existing = prev[peerId];
        if (!existing) return prev;
        const updated = { ...existing };
        if (updated.audioTrack?.id === track.id) {
          delete updated.audioTrack;
          delete updated.audioStream;
        }
        if (updated.cameraTrack?.id === track.id) {
          delete updated.cameraTrack;
          delete updated.cameraStream;
        }
        if (updated.screenTrack?.id === track.id) {
          delete updated.screenTrack;
          delete updated.screenStream;
        }
        return { ...prev, [peerId]: updated };
      });
    };
  }, []);

  // Get or initialize WebRTC peer connection using W3C Perfect Negotiation
  const getOrCreatePeerConnection = useCallback((peerId: string): RemotePeerEntry => {
    let entry = peerConnectionsRef.current.get(peerId);
    if (entry) return entry;

    const myCid = myClientIdRef.current || '';
    const isPolite = myCid.localeCompare(peerId) > 0;
    const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });

    entry = {
      peerId,
      pc,
      isPolite,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      iceCandidateQueue: [],
    };
    peerConnectionsRef.current.set(peerId, entry);

    // Add audio and video transceivers to negotiate bidirectional media lines immediately
    const audioTransceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
    const videoTransceiver = pc.addTransceiver('video', { direction: 'sendrecv' });

    // Attach active local audio if currently running
    if (localAudioTrackRef.current) {
      audioTransceiver.sender.replaceTrack(localAudioTrackRef.current).catch(() => {});
    }

    // Attach active local camera video if currently running
    if (localVideoTrackRef.current) {
      videoTransceiver.sender.replaceTrack(localVideoTrackRef.current).catch(() => {});
    }

    // Attach active screen share if currently sharing
    if (localScreenTrackRef.current && localScreenStreamRef.current) {
      pc.addTrack(localScreenTrackRef.current, localScreenStreamRef.current);
    }

    // Perfect Negotiation: negotiationneeded handler
    pc.onnegotiationneeded = async () => {
      try {
        entry!.makingOffer = true;
        await pc.setLocalDescription();
        sendWs({
          type: 'rtc:signal',
          targetId: peerId,
          signal: { type: 'description', description: pc.localDescription },
        });
      } catch (err) {
        console.warn('[WebRTC] Negotiation error with peer', peerId, err);
      } finally {
        entry!.makingOffer = false;
      }
    };

    // ICE Candidate emission
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        sendWs({
          type: 'rtc:signal',
          targetId: peerId,
          signal: {
            type: 'candidate',
            candidate: candidate.toJSON ? candidate.toJSON() : candidate,
          },
        });
      }
    };

    // Incoming remote track
    pc.ontrack = (event) => {
      const track = event.track;
      const stream = event.streams[0] || new MediaStream([track]);
      handleRemoteTrack(peerId, track, stream);
    };

    const handleConnChange = () => {
      updateRtcMeshStatus();
    };
    pc.onconnectionstatechange = handleConnChange;
    pc.oniceconnectionstatechange = handleConnChange;

    updateRtcMeshStatus();
    return entry;
  }, [handleRemoteTrack, sendWs, updateRtcMeshStatus]);

  // Handle incoming signaling message (offer, answer, ICE candidate)
  const handleRtcSignal = useCallback(async (fromId: string, signal: any) => {
    if (!fromId || !signal) return;
    const entry = getOrCreatePeerConnection(fromId);
    const pc = entry.pc;

    if (signal.type === 'description' && signal.description) {
      const description = signal.description as RTCSessionDescriptionInit;
      const readyForOffer =
        !entry.makingOffer && (pc.signalingState === 'stable' || entry.isSettingRemoteAnswerPending);
      const offerCollision = description.type === 'offer' && !readyForOffer;

      entry.ignoreOffer = !entry.isPolite && offerCollision;
      if (entry.ignoreOffer) {
        return;
      }

      entry.isSettingRemoteAnswerPending = description.type === 'answer';
      await pc.setRemoteDescription(description);
      entry.isSettingRemoteAnswerPending = false;

      // Drain buffered ICE candidates now that remote description is set
      while (entry.iceCandidateQueue.length > 0) {
        const cand = entry.iceCandidateQueue.shift();
        if (cand) {
          try {
            await pc.addIceCandidate(cand);
          } catch (e) {
            console.warn('[WebRTC] Buffered ICE candidate error:', e);
          }
        }
      }

      // If remote sent an offer, reply with local answer
      if (description.type === 'offer') {
        await pc.setLocalDescription();
        sendWs({
          type: 'rtc:signal',
          targetId: fromId,
          signal: { type: 'description', description: pc.localDescription },
        });
      }
    } else if (signal.type === 'candidate' && signal.candidate) {
      const candidateInit = signal.candidate as RTCIceCandidateInit;
      try {
        if (pc.remoteDescription && pc.remoteDescription.type) {
          await pc.addIceCandidate(candidateInit);
        } else {
          entry.iceCandidateQueue.push(candidateInit);
        }
      } catch (e) {
        if (!entry.ignoreOffer) {
          console.warn('[WebRTC] addIceCandidate error:', e);
        }
      }
    }
  }, [getOrCreatePeerConnection, sendWs]);

  // Synchronize peer mesh with participant roster
  const syncPeerConnections = useCallback((participants: PeerParticipant[]) => {
    const myCid = myClientIdRef.current;
    if (!myCid) return;

    const activePeerIds = new Set(participants.filter((p) => p.clientId !== myCid).map((p) => p.clientId));

    // Create connections for new peers
    for (const peerId of activePeerIds) {
      if (!peerConnectionsRef.current.has(peerId)) {
        getOrCreatePeerConnection(peerId);
      }
    }

    // Clean up connections for departed peers
    for (const [peerId, entry] of peerConnectionsRef.current.entries()) {
      if (!activePeerIds.has(peerId)) {
        try {
          entry.pc.close();
        } catch {}
        peerConnectionsRef.current.delete(peerId);
        setRemoteStreams((prev) => {
          const next = { ...prev };
          delete next[peerId];
          return next;
        });
        setRemoteMediaStates((prev) => {
          const next = { ...prev };
          delete next[peerId];
          return next;
        });
      }
    }
    updateRtcMeshStatus();
  }, [getOrCreatePeerConnection, updateRtcMeshStatus]);

  // Broadcast local media state to all peers
  const broadcastMediaState = useCallback((patch: Partial<PeerMediaState>) => {
    const nextState: PeerMediaState = {
      audio: localAudioOn,
      video: localVideoOn,
      screen: screenOn,
      screenTrackId: localScreenTrackRef.current?.id,
      cameraTrackId: localVideoTrackRef.current?.id,
      ...patch,
    };
    sendWs({
      type: 'rtc:media-state',
      state: nextState,
    });
  }, [localAudioOn, localVideoOn, screenOn, sendWs]);

  const applyServerMessage = useCallback((msg: any, expectedRoomCode: string) => {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'pong' || msg.type === 'heartbeat') {
      if (typeof msg.serverTime === 'number') {
        serverClockOffsetRef.current = msg.serverTime - Date.now();
      }
      return;
    }

    if (msg.type === 'room:error') {
      setErrorMsg(msg.error || 'Classroom server rejected request.');
      return;
    }

    // Handle WebRTC direct signaling
    if (msg.type === 'rtc:signal') {
      const fromId = String(msg.fromId || '');
      if (fromId && fromId !== myClientIdRef.current) {
        void handleRtcSignal(fromId, msg.signal);
      }
      return;
    }

    // Handle remote media state broadcast
    if (msg.type === 'rtc:media-state' && msg.clientId) {
      const fromId = String(msg.clientId);
      if (fromId === myClientIdRef.current) return;
      const state = (msg.state || {}) as PeerMediaState;
      setRemoteMediaStates((prev) => ({
        ...prev,
        [fromId]: state,
      }));
      remoteMediaStatesRef.current[fromId] = state;

      if (state.screen) {
        setRemoteScreenSharerId(fromId);
        setStageTab('screen');
      } else if (!state.screen && remoteScreenSharerIdRef.current === fromId) {
        setRemoteScreenSharerId(null);
        setStageTab((curr) => (curr === 'screen' ? 'slides' : curr));
      }
      return;
    }

    if (msg.type === 'room:joined' || msg.type === 'room:state') {
      const nextState = msg.state as RoomState | undefined;
      if (!nextState) return;
      if (normalizeClientRoomCode(nextState.code) !== normalizeClientRoomCode(expectedRoomCode)) {
        return;
      }

      if (typeof nextState.serverTime === 'number') {
        serverClockOffsetRef.current = nextState.serverTime - Date.now();
      }

      if (msg.type === 'room:joined') {
        if (ackTimerRef.current !== null) {
          window.clearTimeout(ackTimerRef.current);
          ackTimerRef.current = null;
        }
        const ackClientId = String(msg.clientId || '');
        const confirmedMember = nextState.participants.some((p) => p.clientId === ackClientId);
        if (!ackClientId || !confirmedMember) {
          setConnectionStatus('error');
          setErrorMsg('Server did not confirm room membership.');
          return;
        }

        myClientIdRef.current = ackClientId;
        setMyClientId(ackClientId);
        if (msg.sessionToken) {
          sessionTokenRef.current = String(msg.sessionToken);
          try {
            sessionStorage.setItem(`teachrelay_peer_token_${nextState.code}`, String(msg.sessionToken));
          } catch {}
        }
        reconnectAttemptRef.current = 0;
        setJoined(true);
        setConnectionStatus('connected');
        setErrorMsg(null);
        setNoticeBanner(
          msg.reconnected ? 'Connection restored — authoritative room state synchronized.' : null
        );
        if (msg.reconnected) {
          window.setTimeout(() => setNoticeBanner(null), 3500);
        }
        flushPendingOutbox();
      }

      // Guard against out-of-order state packets
      const incomingRev = Number(nextState.revision || 0);
      if (msg.type === 'room:state' && incomingRev > 0 && incomingRev < lastRevisionRef.current) {
        return;
      }
      if (incomingRev > 0) lastRevisionRef.current = incomingRev;

      // Sync slide draft unless it is an echo of our own just-sent keystroke
      const isSelfSlideEcho =
        msg.editedByClientId &&
        msg.editedByClientId === myClientIdRef.current &&
        (msg.clientSeq === slideSeqRef.current || Date.now() - lastLocalSlideEditAtRef.current < 450);

      if (!isSelfSlideEcho) {
        setSlideTitleDraft(nextState.slideTitle || '');
        setSlideContentDraft(nextState.slideContent || '');
      }

      setRoom(nextState);

      // Synchronize WebRTC peer mesh with updated participants list
      syncPeerConnections(nextState.participants);
      return;
    }

    if (msg.type === 'chat:new' && msg.message) {
      if (typeof msg.revision === 'number' && msg.revision > lastRevisionRef.current) {
        lastRevisionRef.current = msg.revision;
      }
      setRoom((prev) => {
        if (!prev) return prev;
        if (prev.messages.some((m) => m.id === msg.message.id)) return prev;
        return { ...prev, messages: [...prev.messages, msg.message] };
      });
      return;
    }

    if (msg.type === 'wb:stroke' && msg.op) {
      if (typeof msg.revision === 'number' && msg.revision > lastRevisionRef.current) {
        lastRevisionRef.current = msg.revision;
      }
      setRoom((prev) => {
        if (!prev) return prev;
        if (prev.whiteboardOps.some((o) => o.id === msg.op.id)) return prev;
        return { ...prev, whiteboardOps: [...prev.whiteboardOps, msg.op] };
      });
      return;
    }

    if (msg.type === 'wb:sync' && Array.isArray(msg.whiteboardOps)) {
      if (typeof msg.revision === 'number' && msg.revision > lastRevisionRef.current) {
        lastRevisionRef.current = msg.revision;
      }
      setRoom((prev) => (prev ? { ...prev, whiteboardOps: msg.whiteboardOps } : prev));
      return;
    }

    if (msg.type === 'wb:clear') {
      if (typeof msg.revision === 'number' && msg.revision > lastRevisionRef.current) {
        lastRevisionRef.current = msg.revision;
      }
      setRoom((prev) => (prev ? { ...prev, whiteboardOps: [] } : prev));
    }
  }, [flushPendingOutbox, handleRtcSignal, syncPeerConnections]);

  const connectViaSseFallback = useCallback(
    async (joinInfo: { roomCode: string; name: string; role: 'teacher' | 'student'; topic: string }) => {
      closeActiveTransport();
      transportModeRef.current = 'sse-http';
      setTransportMode('sse-http');
      const clientId = myClientIdRef.current || getTabClientId();
      const sessionToken = sessionTokenRef.current || undefined;

      try {
        const res = await fetch(`/api/peer/rooms/${encodeURIComponent(joinInfo.roomCode)}/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'join',
            roomCode: joinInfo.roomCode,
            clientId,
            sessionToken,
            name: joinInfo.name,
            role: joinInfo.role,
            topic: joinInfo.topic,
            subject: 'Computer Science',
          }),
        });
        const data = await res.json();
        if (!res.ok || data.type !== 'room:joined') {
          throw new Error(data.error || 'Unable to connect to classroom.');
        }
        applyServerMessage(data, joinInfo.roomCode);

        const sse = new EventSource(`/api/peer/rooms/${encodeURIComponent(joinInfo.roomCode)}/stream`);
        sseRef.current = sse;
        sse.addEventListener('peer', (evt: MessageEvent) => {
          try {
            const parsed = JSON.parse(evt.data);
            applyServerMessage(parsed, joinInfo.roomCode);
          } catch {}
        });
        sse.onerror = () => {
          if (shouldStayJoinedRef.current) {
            setConnectionStatus('reconnecting');
          }
        };
      } catch (err: any) {
        setConnectionStatus('error');
        setErrorMsg(err?.message || 'Unable to reach the classroom server.');
      }
    },
    [applyServerMessage]
  );

  const openWebSocketConnection = useCallback(
    (
      joinInfo: { roomCode: string; name: string; role: 'teacher' | 'student'; topic: string },
      isReconnect: boolean
    ) => {
      clearTimers();
      closeActiveTransport();
      transportModeRef.current = 'websocket';
      setTransportMode('websocket');
      setConnectionStatus(isReconnect ? 'reconnecting' : 'connecting');

      const tabClientId = myClientIdRef.current || getTabClientId();
      myClientIdRef.current = tabClientId;
      let storedToken = sessionTokenRef.current;
      if (!storedToken) {
        try {
          storedToken = sessionStorage.getItem(`teachrelay_peer_token_${joinInfo.roomCode}`);
        } catch {}
      }

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/peer`);
      wsRef.current = ws;

      let receivedAck = false;

      // Require server membership acknowledgment before ever marking Connected
      ackTimerRef.current = window.setTimeout(() => {
        if (!receivedAck && wsRef.current === ws) {
          try {
            ws.close();
          } catch {}
          if (shouldStayJoinedRef.current && reconnectAttemptRef.current >= 2) {
            void connectViaSseFallback(joinInfo);
          } else {
            setConnectionStatus('error');
            setErrorMsg('Classroom server did not acknowledge room membership in time.');
          }
        }
      }, 8000);

      ws.onopen = () => {
        if (wsRef.current !== ws) return;
        ws.send(
          JSON.stringify({
            type: 'join',
            roomCode: joinInfo.roomCode,
            clientId: tabClientId,
            sessionToken: storedToken || undefined,
            name: joinInfo.name,
            role: joinInfo.role,
            topic: joinInfo.topic,
            subject: 'Computer Science',
          })
        );

        heartbeatTimerRef.current = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
          }
        }, 15_000);
      };

      ws.onmessage = (evt) => {
        if (wsRef.current !== ws) return;
        try {
          const msg = JSON.parse(evt.data);
          if (msg.type === 'room:joined') {
            receivedAck = true;
          }
          applyServerMessage(msg, joinInfo.roomCode);
        } catch {}
      };

      ws.onclose = (evt) => {
        if (wsRef.current !== ws) return;
        if (ackTimerRef.current !== null) {
          window.clearTimeout(ackTimerRef.current);
          ackTimerRef.current = null;
        }
        if (heartbeatTimerRef.current !== null) {
          window.clearInterval(heartbeatTimerRef.current);
          heartbeatTimerRef.current = null;
        }

        // Code 4001 means superseded by our own newer socket
        if (evt.code === 4001 || !shouldStayJoinedRef.current) {
          return;
        }

        const attempt = reconnectAttemptRef.current;
        reconnectAttemptRef.current = attempt + 1;

        if (!receivedAck && attempt >= 2) {
          void connectViaSseFallback(joinInfo);
          return;
        }

        setConnectionStatus('reconnecting');
        const delayMs = Math.min(5000, 700 * Math.pow(1.7, attempt));
        reconnectTimerRef.current = window.setTimeout(() => {
          if (shouldStayJoinedRef.current && activeJoinRef.current) {
            openWebSocketConnection(activeJoinRef.current, true);
          }
        }, delayMs);
      };

      ws.onerror = () => {
        if (wsRef.current !== ws) return;
        if (!receivedAck && shouldStayJoinedRef.current) {
          setErrorMsg('Connecting to live classroom WebSocket…');
        }
      };
    },
    [applyServerMessage, connectViaSseFallback]
  );

  const joinRoom = (codeOverride?: string) => {
    const code = normalizeClientRoomCode(codeOverride || roomCodeInput);
    if (!code) return;
    setRoomCodeInput(code);
    setErrorMsg(null);
    setNoticeBanner(null);
    lastRevisionRef.current = 0;

    const joinInfo = {
      roomCode: code,
      name: name.trim() || 'Participant',
      role,
      topic: topicInput,
    };
    activeJoinRef.current = joinInfo;
    shouldStayJoinedRef.current = true;
    reconnectAttemptRef.current = 0;
    openWebSocketConnection(joinInfo, false);
  };

  const stopScreenShare = useCallback(() => {
    if (localScreenTrackRef.current) {
      localScreenTrackRef.current.stop();
      localScreenTrackRef.current = null;
    }
    localScreenStreamRef.current = null;
    if (screenRef.current) {
      screenRef.current.srcObject = null;
    }
    for (const entry of peerConnectionsRef.current.values()) {
      const sender = entry.pc.getSenders().find(
        (s) => s.track && s.track === localScreenTrackRef.current
      );
      if (sender) {
        try {
          entry.pc.removeTrack(sender);
        } catch {}
      }
    }
    setScreenOn(false);
    setStageTab((curr) => (curr === 'screen' ? 'slides' : curr));
    broadcastMediaState({ screen: false, screenTrackId: undefined });
  }, [broadcastMediaState]);

  const leaveRoom = useCallback(
    (skipRoomRefresh = false) => {
      shouldStayJoinedRef.current = false;
      clearTimers();

      const activeJoin = activeJoinRef.current;
      const cid = myClientIdRef.current;
      const tok = sessionTokenRef.current;

      if (wsRef.current?.readyState === WebSocket.OPEN) {
        try {
          wsRef.current.send(JSON.stringify({ type: 'leave' }));
        } catch {}
      } else if (activeJoin && cid) {
        void fetch('/api/peer/leave', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ roomCode: activeJoin.roomCode, clientId: cid, sessionToken: tok }),
        }).catch(() => {});
      }

      if (activeJoin) {
        try {
          sessionStorage.removeItem(`teachrelay_peer_token_${activeJoin.roomCode}`);
        } catch {}
      }

      closeActiveTransport();
      activeJoinRef.current = null;
      sessionTokenRef.current = null;
      pendingOutboxRef.current = [];
      lastRevisionRef.current = 0;

      // Close all WebRTC Peer Connections and stop local media tracks
      for (const entry of peerConnectionsRef.current.values()) {
        try {
          entry.pc.close();
        } catch {}
      }
      peerConnectionsRef.current.clear();

      if (localAudioTrackRef.current) {
        localAudioTrackRef.current.stop();
        localAudioTrackRef.current = null;
      }
      if (localVideoTrackRef.current) {
        localVideoTrackRef.current.stop();
        localVideoTrackRef.current = null;
      }
      if (localScreenTrackRef.current) {
        localScreenTrackRef.current.stop();
        localScreenTrackRef.current = null;
      }
      localScreenStreamRef.current = null;
      if (localVideoRef.current) localVideoRef.current.srcObject = null;
      if (screenRef.current) screenRef.current.srcObject = null;

      setLocalAudioOn(false);
      setLocalVideoOn(false);
      setScreenOn(false);
      setRemoteStreams({});
      setRemoteMediaStates({});
      setRemoteScreenSharerId(null);
      setRtcMeshStatus('idle');
      setJoined(false);
      setConnectionStatus('disconnected');
      setRoom(null);
      setNoticeBanner(null);
      if (!skipRoomRefresh) {
        void loadOpenRooms();
      }
    },
    [loadOpenRooms]
  );

  // Cleanly notify server and release media when closing browser tab / navigating away
  useEffect(() => {
    const handleUnload = () => {
      if (!shouldStayJoinedRef.current || !activeJoinRef.current || !myClientIdRef.current) return;
      const payload = JSON.stringify({
        roomCode: activeJoinRef.current.roomCode,
        clientId: myClientIdRef.current,
        sessionToken: sessionTokenRef.current || '',
      });
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        try {
          wsRef.current.send(JSON.stringify({ type: 'leave' }));
        } catch {}
      }
      if (typeof navigator.sendBeacon === 'function') {
        navigator.sendBeacon('/api/peer/leave', new Blob([payload], { type: 'text/plain' }));
      }
    };
    window.addEventListener('pagehide', handleUnload);
    window.addEventListener('beforeunload', handleUnload);
    return () => {
      window.removeEventListener('pagehide', handleUnload);
      window.removeEventListener('beforeunload', handleUnload);
      leaveRoom(true);
    };
  }, [leaveRoom]);

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text) return;
    sendWs({
      type: 'chat',
      id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      text,
    });
    setChatInput('');
  };

  const syncSlideChanges = (
    patch: { slideTitle?: string; slideContent?: string; slideIndex?: number; addSlide?: boolean },
    immediate = false
  ) => {
    lastLocalSlideEditAtRef.current = Date.now();
    const nextSeq = ++slideSeqRef.current;
    if (slideSyncDebounceRef.current !== null) {
      window.clearTimeout(slideSyncDebounceRef.current);
      slideSyncDebounceRef.current = null;
    }
    const emit = () => {
      sendWs({
        type: 'room:config',
        ...patch,
        clientSeq: nextSeq,
      });
    };
    if (immediate) {
      emit();
    } else {
      slideSyncDebounceRef.current = window.setTimeout(emit, 220);
    }
  };

  const handleWhiteboardStroke = (op: any) => {
    setRoom((prev) => {
      if (!prev) return prev;
      if (prev.whiteboardOps.some((o) => o.id === op.id)) return prev;
      return { ...prev, whiteboardOps: [...prev.whiteboardOps, { ...op, authorId: myClientIdRef.current }] };
    });
    sendWs({ type: 'wb:stroke', op });
  };

  const handleWhiteboardUndo = () => {
    sendWs({ type: 'wb:undo' });
  };

  const handleWhiteboardClear = () => {
    setRoom((prev) => (prev ? { ...prev, whiteboardOps: [] } : prev));
    sendWs({ type: 'wb:clear' });
  };

  const askAiInstructor = async (
    mode: 'welcome' | 'moderate' | 'check_misconceptions' | 'summary'
  ) => {
    if (!room || aiBusy) return;
    setAiBusy(true);
    setErrorMsg(null);
    try {
      const currentPresenter = room.participants.find(
        (p) => p.clientId === room.currentPresenterId
      )?.name;
      const raisedHands = room.participants.filter((p) => p.handRaised).map((p) => p.name);

      const res = await fetch('/api/peer/ai-instructor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          topic: room.topic,
          roomCode: room.code,
          participants: room.participants,
          chatMessages: room.messages,
          raisedHands,
          currentPresenter,
          broadcastToRoom: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'AI Instructor request failed.');

      if (!data.broadcasted) {
        sendWs({
          type: 'ai_instructor_message',
          id: data.messageId,
          text: data.message,
        });
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Could not reach Gemini AI Instructor.');
    } finally {
      setAiBusy(false);
    }
  };

  // Toggle Microphone (Echo Cancellation + Noise Suppression + AGC)
  const toggleMediaAudio = async () => {
    setErrorMsg(null);
    if (localAudioOn) {
      if (localAudioTrackRef.current) {
        localAudioTrackRef.current.enabled = false;
        localAudioTrackRef.current.stop();
        localAudioTrackRef.current = null;
      }
      for (const entry of peerConnectionsRef.current.values()) {
        const sender = entry.pc.getSenders().find((s) => s.track?.kind === 'audio');
        if (sender) {
          sender.replaceTrack(null).catch(() => {});
        }
      }
      setLocalAudioOn(false);
      broadcastMediaState({ audio: false });
    } else {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        const track = stream.getAudioTracks()[0];
        if (!track) throw new Error('No microphone audio track obtained');
        localAudioTrackRef.current = track;

        for (const entry of peerConnectionsRef.current.values()) {
          const sender = entry.pc.getSenders().find((s) => s.track?.kind === 'audio');
          if (sender) {
            await sender.replaceTrack(track);
          } else {
            entry.pc.addTrack(track, stream);
          }
        }
        setLocalAudioOn(true);
        broadcastMediaState({ audio: true });
      } catch (err: any) {
        setErrorMsg(
          err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError'
            ? 'Microphone permission denied. Please allow microphone access in your browser settings.'
            : `Microphone error: ${err.message || 'Unable to access microphone'}`
        );
      }
    }
  };

  // Toggle Camera
  const toggleMediaVideo = async () => {
    setErrorMsg(null);
    if (localVideoOn) {
      if (localVideoTrackRef.current) {
        localVideoTrackRef.current.stop();
        localVideoTrackRef.current = null;
      }
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = null;
      }
      for (const entry of peerConnectionsRef.current.values()) {
        const sender = entry.pc.getSenders().find(
          (s) => s.track?.kind === 'video' && s.track !== localScreenTrackRef.current
        );
        if (sender) {
          sender.replaceTrack(null).catch(() => {});
        }
      }
      setLocalVideoOn(false);
      broadcastMediaState({ video: false, cameraTrackId: undefined });
    } else {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 640 },
            height: { ideal: 480 },
            frameRate: { ideal: 24 },
          },
        });
        const track = stream.getVideoTracks()[0];
        if (!track) throw new Error('No camera video track obtained');
        localVideoTrackRef.current = track;

        if (localVideoRef.current) {
          localVideoRef.current.srcObject = new MediaStream([track]);
        }

        for (const entry of peerConnectionsRef.current.values()) {
          const sender = entry.pc.getSenders().find(
            (s) => s.track?.kind === 'video' && s.track !== localScreenTrackRef.current
          );
          if (sender) {
            await sender.replaceTrack(track);
          } else {
            entry.pc.addTrack(track, stream);
          }
        }
        setLocalVideoOn(true);
        broadcastMediaState({ video: true, cameraTrackId: track.id });
      } catch (err: any) {
        setErrorMsg(
          err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError'
            ? 'Camera permission denied. Please allow camera access in your browser settings.'
            : `Camera error: ${err.message || 'Unable to access camera'}`
        );
      }
    }
  };

  // Toggle Screen Share
  const toggleScreen = async () => {
    setErrorMsg(null);
    if (screenOn) {
      stopScreenShare();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { cursor: 'always' } as any,
        audio: false,
      });
      const track = stream.getVideoTracks()[0];
      if (!track) throw new Error('No screen display track obtained');
      localScreenTrackRef.current = track;
      localScreenStreamRef.current = stream;

      track.addEventListener('ended', () => {
        stopScreenShare();
      });

      if (screenRef.current) {
        screenRef.current.srcObject = stream;
      }

      for (const entry of peerConnectionsRef.current.values()) {
        entry.pc.addTrack(track, stream);
      }
      setScreenOn(true);
      setStageTab('screen');
      broadcastMediaState({
        screen: true,
        screenTrackId: track.id,
      });
    } catch (err: any) {
      if (err.name !== 'AbortError' && err.name !== 'NotAllowedError') {
        setErrorMsg(`Screen share error: ${err.message || 'Unable to share screen'}`);
      }
    }
  };

  if (!joined || !room) {
    return (
      <div className="max-w-[1100px] mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8 space-y-6">
        <div className="space-y-1.5">
          <h2 className="font-display font-bold text-2xl text-slate-900 dark:text-slate-100">
            Real Peer Classroom
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
            Real multi-user rooms with peer-to-peer WebRTC audio, video, and live screen sharing, powered by live WebSockets and supervised by the Gemini AI Instructor. Open this same link in a second browser window or share the room code to collaborate with real participants.
          </p>
        </div>

        <div className="grid lg:grid-cols-12 gap-6 items-start">
          {/* Create / Join Form */}
          <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
            <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
              Create or Join a Live Room
            </h3>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Your Display Name
                </label>
                <input
                  type="text"
                  data-testid="display-name-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Role
                </label>
                <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                  {(['teacher', 'student'] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      data-testid={`role-${r}-btn`}
                      onClick={() => setRole(r)}
                      className={`py-2 rounded-md text-xs font-medium capitalize transition-colors ${
                        role === r
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Room Code
                </label>
                <input
                  type="text"
                  data-testid="room-code-input"
                  value={roomCodeInput}
                  onChange={(e) => setRoomCodeInput(e.target.value.toUpperCase())}
                  placeholder="CS-2026"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono uppercase outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Session Topic
                </label>
                <select
                  value={topicInput}
                  onChange={(e) => setTopicInput(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  {PREDEFINED_TOPICS.map((t) => (
                    <option key={t.topic} value={t.topic}>
                      {t.topic}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {errorMsg && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <button
              type="button"
              data-testid="join-live-room-btn"
              disabled={connectionStatus === 'connecting'}
              onClick={() => joinRoom()}
              className="w-full py-3 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors inline-flex items-center justify-center gap-2"
            >
              {connectionStatus === 'connecting' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Connecting to classroom…
                </>
              ) : (
                'Join Live Room'
              )}
            </button>

            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              <strong>WebRTC Multi-User Features:</strong> Peer-to-peer two-way audio, live remote camera streams, and presenter screen sharing stream directly between participants over WebRTC mesh. STUN servers are automatically configured with optional TURN support for enterprise NAT traversal.
            </p>
          </div>

          {/* Live Room Directory */}
          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-semibold text-base text-slate-900 dark:text-slate-100">
                Active Open Rooms
              </h3>
              <button
                type="button"
                onClick={loadOpenRooms}
                className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                Refresh
              </button>
            </div>

            {openRooms.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-1">
                <Users className="w-6 h-6 mx-auto text-slate-400" />
                <p>No active peer rooms right now.</p>
                <p>Enter a code on the left to open the first room.</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {openRooms.map((r) => (
                  <div key={r.code} className="py-3 flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-mono">
                        {r.code}
                      </div>
                      <div className="text-xs text-slate-500">
                        {r.topic} · {r.participantCount} real connected
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={connectionStatus === 'connecting'}
                      onClick={() => joinRoom(r.code)}
                      className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100"
                    >
                      Join
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const me = room.participants.find((p) => p.clientId === myClientId);
  const presenter = room.participants.find((p) => p.clientId === room.currentPresenterId);
  const onlineCount = room.participantCount ?? room.participants.length;
  const isConfirmedConnected = connectionStatus === 'connected' && Boolean(me);
  const slidesCount = Math.max(1, room.slides?.length || 1);
  const currentSlideIdx = Math.min(room.slideIndex || 0, slidesCount - 1);
  const peerCount = Math.max(0, room.participants.length - 1);

  const statusText =
    isConfirmedConnected
      ? `Connected · ${onlineCount} online`
      : connectionStatus === 'reconnecting'
      ? `Reconnecting… · ${onlineCount} online`
      : connectionStatus === 'connecting'
      ? 'Connecting…'
      : 'Disconnected';

  const remoteScreenSharer = room.participants.find((p) => p.clientId === remoteScreenSharerId);

  return (
    <div className="h-[calc(100vh-4rem)] flex flex-col overflow-hidden bg-slate-50 dark:bg-slate-950">
      {/* Hidden Remote Audio Elements */}
      {Object.entries(remoteStreams).map(([peerId, streams]) => (
        <RemoteAudioPlayer
          key={peerId}
          stream={streams.audioStream}
          onAutoplayBlocked={() => setAutoplayBlocked(true)}
        />
      ))}

      {/* Autoplay blocked banner */}
      {autoplayBlocked && (
        <div className="px-4 py-2 bg-indigo-600 text-white text-xs flex items-center justify-between gap-3 shrink-0">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <VolumeX className="w-4 h-4 shrink-0" />
            Classroom audio is muted by your browser autoplay policy.
          </span>
          <button
            type="button"
            onClick={() => {
              document.querySelectorAll('audio').forEach((el) => {
                el.play().catch(() => {});
              });
              setAutoplayBlocked(false);
            }}
            className="px-3 py-1 rounded bg-white text-indigo-700 font-semibold text-xs hover:bg-indigo-50"
          >
            Click to Unmute Audio
          </button>
        </div>
      )}

      {/* Top Room Toolbar */}
      <div className="px-4 py-2.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(room.code);
              setCopiedCode(true);
              window.setTimeout(() => setCopiedCode(false), 1800);
            }}
            className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 font-mono text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5"
          >
            {room.code}
            {copiedCode ? <Check className="w-3 h-3 text-teal-600" /> : <Copy className="w-3 h-3" />}
          </button>
          <span className="font-display font-semibold text-sm text-slate-900 dark:text-slate-100 truncate">
            {room.topic}
          </span>

          {/* WebSocket Server State Badge */}
          <span
            data-testid="peer-connection-status"
            className={`text-xs tabular-nums inline-flex items-center gap-1.5 font-medium ${
              isConfirmedConnected
                ? 'text-teal-700 dark:text-teal-400'
                : connectionStatus === 'reconnecting'
                ? 'text-amber-700 dark:text-amber-400'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isConfirmedConnected
                  ? 'bg-teal-500'
                  : connectionStatus === 'reconnecting'
                  ? 'bg-amber-500 animate-pulse'
                  : 'bg-red-500'
              }`}
            />
            {statusText}
            {transportMode === 'sse-http' && isConfirmedConnected ? ' (HTTP Sync)' : ''}
          </span>

          {/* WebRTC P2P Status Pill */}
          <span
            data-testid="webrtc-mesh-status"
            className="text-xs tabular-nums inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-mono text-[11px]"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                rtcMeshStatus === 'connected'
                  ? 'bg-emerald-500'
                  : rtcMeshStatus === 'connecting'
                  ? 'bg-amber-500 animate-pulse'
                  : peerCount > 0
                  ? 'bg-indigo-400'
                  : 'bg-slate-400'
              }`}
            />
            {peerCount === 0
              ? 'WebRTC: Ready'
              : rtcMeshStatus === 'connected'
              ? `WebRTC: P2P Connected (${peerCount} peer${peerCount === 1 ? '' : 's'})`
              : rtcMeshStatus === 'connecting'
              ? 'WebRTC: Negotiating…'
              : rtcMeshStatus === 'reconnecting'
              ? 'WebRTC: Reconnecting…'
              : `WebRTC: Mesh (${peerCount} peers)`}
          </span>
        </div>

        <div className="flex items-center flex-wrap gap-2">
          {/* Timer controls */}
          <div className="flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800">
            <span className="font-mono tabular-nums text-xs font-semibold px-1.5">
              {formatTimeMMSS(displaySeconds)}
            </span>
            <button
              type="button"
              onClick={() =>
                sendWs({ type: 'timer:control', action: room.timerRunning ? 'pause' : 'start' })
              }
              aria-label={room.timerRunning ? 'Pause timer' : 'Start timer'}
              className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-700"
            >
              {room.timerRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => sendWs({ type: 'timer:control', action: 'reset' })}
              aria-label="Reset timer"
              className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-700"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => sendWs({ type: 'hand:toggle' })}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors ${
              me?.handRaised
                ? 'bg-amber-50 border-amber-400 text-amber-800 dark:bg-amber-950/50 dark:text-amber-200'
                : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
            }`}
          >
            <Hand className="w-3.5 h-3.5" />
            {me?.handRaised ? 'Lower Hand' : 'Raise Hand'}
          </button>

          {/* WebRTC Microphone Control */}
          <button
            type="button"
            onClick={toggleMediaAudio}
            aria-label={localAudioOn ? 'Mute microphone' : 'Unmute microphone'}
            title={localAudioOn ? 'Microphone On (Transmit audio)' : 'Microphone Muted'}
            className={`p-1.5 rounded-lg border transition-colors ${
              localAudioOn
                ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400'
                : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
            }`}
          >
            {localAudioOn ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
          </button>

          {/* WebRTC Camera Control */}
          <button
            type="button"
            onClick={toggleMediaVideo}
            aria-label={localVideoOn ? 'Turn camera off' : 'Turn camera on'}
            title={localVideoOn ? 'Camera On (Transmit video)' : 'Camera Off'}
            className={`p-1.5 rounded-lg border transition-colors ${
              localVideoOn
                ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400'
                : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
            }`}
          >
            {localVideoOn ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
          </button>

          {/* WebRTC Live Screen Sharing Control */}
          <button
            type="button"
            onClick={toggleScreen}
            aria-label={screenOn ? 'Stop sharing screen' : 'Share screen'}
            title={screenOn ? 'Screen Sharing Active · Click to Stop' : 'Share Screen via WebRTC'}
            className={`p-1.5 rounded-lg border transition-colors ${
              screenOn
                ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400'
                : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
            }`}
          >
            <MonitorUp className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => leaveRoom()}
            className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-800 text-white text-xs font-medium inline-flex items-center gap-1"
          >
            <LogOut className="w-3.5 h-3.5" />
            Leave
          </button>
        </div>
      </div>

      {connectionStatus === 'reconnecting' && (
        <div className="px-4 py-2 bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5">
            <WifiOff className="w-3.5 h-3.5" />
            Temporary disconnection detected. Reconnecting to room {room.code} and restoring authoritative state…
          </span>
        </div>
      )}

      {noticeBanner && connectionStatus === 'connected' && (
        <div className="px-4 py-1.5 bg-teal-50 dark:bg-teal-950/40 border-b border-teal-200 dark:border-teal-800 text-xs text-teal-800 dark:text-teal-200 flex items-center justify-between">
          <span>{noticeBanner}</span>
          <button onClick={() => setNoticeBanner(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="px-4 py-2 bg-red-50 dark:bg-red-950/50 border-b border-red-200 text-xs text-red-700 dark:text-red-300 flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5" /> {errorMsg}
          </span>
          <button onClick={() => setErrorMsg(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Room Workspace Grid */}
      <div className="flex-1 min-h-0 grid lg:grid-cols-12 gap-4 p-4 overflow-y-auto lg:overflow-hidden">
        {/* Left: Collaborative Stage + Participant Video Grid (7 cols) */}
        <div className="lg:col-span-7 flex flex-col gap-3 min-h-[380px] lg:min-h-0">
          <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800">
              {(
                [
                  { id: 'slides', label: 'Shared Slide', icon: Presentation },
                  { id: 'whiteboard', label: 'Live Whiteboard', icon: PenTool },
                  {
                    id: 'screen',
                    label: screenOn
                      ? 'Sharing Screen'
                      : remoteScreenSharerId
                      ? `${remoteScreenSharer?.name || 'Peer'}'s Screen`
                      : 'Screen Share',
                    icon: MonitorUp,
                  },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setStageTab(id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                    stageTab === id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                  {id === 'screen' && (screenOn || remoteScreenSharerId) && (
                    <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                  )}
                </button>
              ))}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Presenter:{' '}
              <strong className="text-slate-900 dark:text-slate-100">
                {presenter?.name || 'Unassigned'}
              </strong>
            </div>
          </div>

          {/* Main Collaborative Stage Area */}
          <div className="flex-1 min-h-[260px]">
            {stageTab === 'slides' && (
              <div className="h-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col gap-4">
                <div className="flex items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
                  <input
                    type="text"
                    value={slideTitleDraft}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSlideTitleDraft(val);
                      syncSlideChanges({ slideTitle: val });
                    }}
                    onBlur={() => syncSlideChanges({ slideTitle: slideTitleDraft, slideContent: slideContentDraft }, true)}
                    className="flex-1 font-display font-bold text-xl bg-transparent text-slate-900 dark:text-slate-100 outline-none focus:text-indigo-700 dark:focus:text-indigo-300"
                  />
                  <div className="flex items-center gap-1 shrink-0 text-xs text-slate-500">
                    <button
                      type="button"
                      disabled={currentSlideIdx <= 0}
                      onClick={() => syncSlideChanges({ slideIndex: currentSlideIdx - 1 }, true)}
                      aria-label="Previous slide"
                      className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <span className="font-mono tabular-nums px-1">
                      {currentSlideIdx + 1}/{slidesCount}
                    </span>
                    <button
                      type="button"
                      disabled={currentSlideIdx >= slidesCount - 1}
                      onClick={() => syncSlideChanges({ slideIndex: currentSlideIdx + 1 }, true)}
                      aria-label="Next slide"
                      className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => syncSlideChanges({ addSlide: true }, true)}
                      title="Add shared slide"
                      aria-label="Add shared slide"
                      className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-indigo-600 dark:text-indigo-400"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <textarea
                  value={slideContentDraft}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSlideContentDraft(val);
                    syncSlideChanges({ slideContent: val });
                  }}
                  onBlur={() => syncSlideChanges({ slideTitle: slideTitleDraft, slideContent: slideContentDraft }, true)}
                  className="flex-1 bg-transparent text-sm leading-relaxed text-slate-700 dark:text-slate-300 outline-none resize-none"
                  placeholder="Write shared lesson notes, formulas, or discussion prompts synced live to everyone in the room..."
                />
              </div>
            )}

            {stageTab === 'whiteboard' && (
              <WhiteboardCanvas
                externalOps={room.whiteboardOps}
                onRemoteStroke={handleWhiteboardStroke}
                onRemoteUndo={handleWhiteboardUndo}
                onRemoteClear={handleWhiteboardClear}
              />
            )}

            {stageTab === 'screen' && (
              <div className="h-full bg-slate-950 rounded-xl border border-slate-800 flex flex-col relative overflow-hidden">
                {screenOn ? (
                  <>
                    <video
                      ref={screenRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full flex-1 object-contain bg-black"
                    />
                    <div className="p-3 bg-slate-900/90 border-t border-slate-800 flex items-center justify-between text-xs text-slate-200">
                      <span className="inline-flex items-center gap-2 font-medium">
                        <Radio className="w-3.5 h-3.5 text-red-500 animate-pulse" />
                        You are sharing your screen with the classroom via WebRTC
                      </span>
                      <button
                        type="button"
                        onClick={stopScreenShare}
                        className="px-3 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white font-medium transition-colors"
                      >
                        Stop Sharing
                      </button>
                    </div>
                  </>
                ) : remoteScreenSharerId && remoteStreams[remoteScreenSharerId]?.screenStream ? (
                  <>
                    <div className="w-full flex-1 relative bg-black flex items-center justify-center overflow-hidden">
                      <RemoteVideoPlayer
                        stream={remoteStreams[remoteScreenSharerId].screenStream}
                        className="w-full h-full object-contain"
                      />
                    </div>
                    <div className="p-3 bg-slate-900/90 border-t border-slate-800 flex items-center justify-between text-xs text-slate-200">
                      <span className="inline-flex items-center gap-2 font-medium">
                        <Radio className="w-3.5 h-3.5 text-red-500 animate-pulse" />
                        Viewing {remoteScreenSharer?.name || 'Participant'}'s Screen
                      </span>
                      <span className="text-[11px] text-slate-400 font-mono">
                        Live WebRTC P2P Stream
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="h-full flex items-center justify-center p-6 text-center space-y-4">
                    <div className="space-y-2 max-w-md">
                      <MonitorUp className="w-10 h-10 mx-auto text-slate-500" />
                      <h4 className="font-semibold text-slate-200 text-base">Share Screen with Classroom</h4>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        Present code, live terminals, presentations, or diagrams directly to all connected students and teachers via peer-to-peer WebRTC.
                      </p>
                    </div>
                    <div>
                      <button
                        type="button"
                        onClick={toggleScreen}
                        className="px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors"
                      >
                        <MonitorUp className="w-4 h-4" />
                        Start Screen Share
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Real WebRTC Multi-Participant Video Strip */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 shrink-0 space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                Connected Participants ({room.participants.length})
              </span>
              <span className="text-[11px]">
                Audio &amp; Video transmitted via WebRTC Mesh
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {room.participants.map((p) => {
                const isMe = p.clientId === myClientId;
                const queueIdx = room.presenterQueue.indexOf(p.clientId);
                const isPresenting = room.currentPresenterId === p.clientId;
                const mediaState = isMe
                  ? { audio: localAudioOn, video: localVideoOn, screen: screenOn }
                  : remoteMediaStates[p.clientId] || { audio: false, video: false, screen: false };

                const remoteCameraStream = !isMe ? remoteStreams[p.clientId]?.cameraStream : undefined;
                const hasVideoFeed = isMe ? localVideoOn : Boolean(mediaState.video && remoteCameraStream);

                return (
                  <div
                    key={p.clientId}
                    data-testid={`participant-card-${p.clientId}`}
                    className={`relative w-44 h-32 rounded-lg border overflow-hidden flex flex-col justify-between p-2 transition-all ${
                      isPresenting
                        ? 'border-indigo-400 dark:border-indigo-600 bg-indigo-50/40 dark:bg-indigo-950/30 ring-1 ring-indigo-400/40'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900'
                    }`}
                  >
                    {/* Live Video Feed or Avatar View */}
                    {hasVideoFeed ? (
                      <div className="absolute inset-0 z-0 bg-slate-950">
                        {isMe ? (
                          <video
                            ref={localVideoRef}
                            autoPlay
                            muted
                            playsInline
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <RemoteVideoPlayer
                            stream={remoteCameraStream}
                            className="w-full h-full object-cover"
                          />
                        )}
                      </div>
                    ) : (
                      <div className="absolute inset-0 z-0 bg-gradient-to-br from-slate-100 to-slate-200 dark:from-slate-900 dark:to-slate-800 flex items-center justify-center">
                        <div className="w-12 h-12 rounded-full bg-indigo-100 dark:bg-indigo-950 border border-indigo-200 dark:border-indigo-800 flex items-center justify-center font-display font-bold text-lg text-indigo-700 dark:text-indigo-300">
                          {p.name.charAt(0).toUpperCase()}
                        </div>
                      </div>
                    )}

                    {/* Top Overlay Badges */}
                    <div className="relative z-10 flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1">
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider bg-black/60 text-white backdrop-blur-sm">
                          {p.role}
                        </span>
                        {isPresenting && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-indigo-600/90 text-white backdrop-blur-sm">
                            Presenter
                          </span>
                        )}
                      </div>

                      {/* Mic Status Indicator */}
                      <span
                        className={`p-1 rounded-full backdrop-blur-sm ${
                          mediaState.audio
                            ? 'bg-emerald-600/90 text-white'
                            : 'bg-black/60 text-slate-300'
                        }`}
                        title={mediaState.audio ? 'Microphone Active' : 'Microphone Muted'}
                      >
                        {mediaState.audio ? (
                          <Mic className="w-3 h-3" />
                        ) : (
                          <MicOff className="w-3 h-3 text-red-400" />
                        )}
                      </span>
                    </div>

                    {/* Bottom Overlay Info */}
                    <div className="relative z-10 flex items-end justify-between gap-1">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white drop-shadow-md truncate">
                          {p.name} {isMe ? '(You)' : ''}
                        </div>
                        {p.handRaised && (
                          <div className="text-[10px] text-amber-300 drop-shadow-md flex items-center gap-0.5 font-medium">
                            <Hand className="w-2.5 h-2.5" /> Hand Raised{queueIdx >= 0 ? ` #${queueIdx + 1}` : ''}
                          </div>
                        )}
                      </div>

                      {me?.role === 'teacher' && room.currentPresenterId !== p.clientId && (
                        <button
                          type="button"
                          onClick={() => sendWs({ type: 'presenter:set', presenterId: p.clientId })}
                          className="px-1.5 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-[10px] font-medium text-white shadow"
                        >
                          Stage
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right: Chat + Gemini AI Instructor Controls (5 cols) */}
        <div className="lg:col-span-5 flex flex-col gap-3 min-h-[380px] lg:min-h-0">
          {/* AI Instructor Supervision Bar */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 shrink-0 space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-indigo-700 dark:text-indigo-400 inline-flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                Gemini AI Instructor Supervision
              </div>
              {aiBusy && <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600" />}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { mode: 'welcome', label: 'Welcome Class' },
                  { mode: 'moderate', label: 'Coordinate Turns' },
                  { mode: 'check_misconceptions', label: 'Check Misconceptions' },
                  { mode: 'summary', label: 'Lesson Summary' },
                ] as const
              ).map((btn) => (
                <button
                  key={btn.mode}
                  type="button"
                  disabled={aiBusy}
                  onClick={() => askAiInstructor(btn.mode)}
                  className="px-2.5 py-1.5 rounded-md bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 text-xs font-medium disabled:opacity-50 transition-colors"
                >
                  {btn.label}
                </button>
              ))}
            </div>
          </div>

          {/* Live Chat Panel */}
          <div className="flex-1 min-h-[240px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-900 dark:text-slate-100">
              Classroom Chat
            </div>

            <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
              {room.messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex flex-col ${
                    m.senderRole === 'system'
                      ? 'items-center'
                      : m.senderId === myClientId
                      ? 'items-end'
                      : 'items-start'
                  }`}
                >
                  {m.senderRole === 'system' ? (
                    <div className="text-[11px] text-slate-500 py-0.5">{m.text}</div>
                  ) : (
                    <div
                      className={`max-w-[90%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                        m.senderRole === 'ai-instructor'
                          ? 'bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 text-slate-900 dark:text-slate-100'
                          : m.senderId === myClientId
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      <div
                        className={`text-[11px] mb-0.5 flex items-center gap-1.5 ${
                          m.senderId === myClientId
                            ? 'text-indigo-100'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        <span className="font-semibold">{m.senderName}</span>
                        <span>·</span>
                        <span className="font-mono tabular-nums">{m.timeLabel}</span>
                      </div>
                      {m.text}
                    </div>
                  )}
                </div>
              ))}
              <div ref={chatEndRef} />
            </div>

            <form
              onSubmit={handleSendChat}
              className="p-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center gap-2"
            >
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Message the real classroom..."
                className="flex-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <button
                type="submit"
                disabled={!chatInput.trim()}
                aria-label="Send message"
                className="p-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white transition-colors"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
};

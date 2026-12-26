import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import net from 'net';
import tls from 'tls';
import { EventEmitter } from 'events';

export interface PeerParticipantRecord {
  clientId: string;
  name: string;
  role: 'teacher' | 'student';
  handRaised: boolean;
  joinedAt: number;
  lastSeenAt: number;
  instanceId: string;
  sessionToken: string;
}

export interface PeerChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  senderRole: 'teacher' | 'student' | 'ai-instructor' | 'system';
  text: string;
  timestamp: number;
  timeLabel: string;
}

export interface PeerSlide {
  title: string;
  content: string;
}

export interface PeerWhiteboardOp {
  id: string;
  authorId?: string;
  tool: string;
  color: string;
  size: number;
  points?: Array<{ x: number; y: number }>;
  start?: { x: number; y: number };
  end?: { x: number; y: number };
  text?: string;
}

export interface StoredPeerRoom {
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
  participants: PeerParticipantRecord[];
  messages: PeerChatMessage[];
  whiteboardOps: PeerWhiteboardOp[];
  revision: number;
  updatedAt: number;
}

export interface PeerRoomSnapshot {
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
  participants: Array<{
    clientId: string;
    name: string;
    role: 'teacher' | 'student';
    handRaised: boolean;
    joinedAt: number;
  }>;
  participantCount: number;
  messages: PeerChatMessage[];
  whiteboardOps: PeerWhiteboardOp[];
  revision: number;
  serverTime: number;
}

export interface CrossInstanceRoomEvent {
  eventId: string;
  originInstanceId: string;
  roomCode: string;
  revision: number;
  payload: any;
  snapshot: PeerRoomSnapshot;
  createdAt: number;
}

export function normalizeRoomCode(raw: string | undefined): string {
  const cleaned = String(raw || 'DEMO-101')
    .trim()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 16);
  return cleaned || 'DEMO-101';
}

export function formatTimeLabel(ts = Date.now()): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function toPublicRoomSnapshot(room: StoredPeerRoom): PeerRoomSnapshot {
  const now = Date.now();
  const remaining =
    room.timerRunning && room.timerEndsAt
      ? Math.max(0, Math.round((room.timerEndsAt - now) / 1000))
      : room.remainingSeconds;

  const activeParticipants = room.participants.map((p) => ({
    clientId: p.clientId,
    name: p.name,
    role: p.role,
    handRaised: p.handRaised,
    joinedAt: p.joinedAt,
  }));

  const currentSlide = room.slides[room.slideIndex] || {
    title: room.slideTitle,
    content: room.slideContent,
  };

  return {
    code: room.code,
    topic: room.topic,
    subject: room.subject,
    durationMinutes: room.durationMinutes,
    timerRunning: room.timerRunning,
    timerEndsAt: room.timerEndsAt,
    remainingSeconds: remaining,
    currentPresenterId: room.currentPresenterId,
    presenterQueue: room.presenterQueue,
    slideIndex: room.slideIndex,
    slides: room.slides,
    slideTitle: currentSlide.title,
    slideContent: currentSlide.content,
    participants: activeParticipants,
    participantCount: activeParticipants.length,
    messages: room.messages.slice(-100),
    whiteboardOps: room.whiteboardOps.slice(-300),
    revision: room.revision,
    serverTime: now,
  };
}

export function createInitialRoom(
  code: string,
  topic = 'Loops',
  subject = 'Computer Science'
): StoredPeerRoom {
  const cleanTopic = String(topic || 'Loops').trim().slice(0, 80) || 'Loops';
  const cleanSubject = String(subject || 'Computer Science').trim().slice(0, 60) || 'Computer Science';
  const defaultTitle = `${cleanTopic} — Overview`;
  const defaultContent =
    'Use this live room to teach real learners collaboratively. Share slides, raise hands, draw on the whiteboard, and invite the AI Instructor to summarize or check misconceptions.';
  return {
    code,
    topic: cleanTopic,
    subject: cleanSubject,
    durationMinutes: 15,
    timerRunning: false,
    timerEndsAt: null,
    remainingSeconds: 15 * 60,
    currentPresenterId: null,
    presenterQueue: [],
    slideIndex: 0,
    slides: [{ title: defaultTitle, content: defaultContent }],
    slideTitle: defaultTitle,
    slideContent: defaultContent,
    participants: [],
    messages: [],
    whiteboardOps: [],
    revision: 1,
    updatedAt: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// Minimal zero-dependency RESP2 Redis client (used automatically if REDIS_URL
// is configured for multi-VM Cloud Run deployments).
// ---------------------------------------------------------------------------
class MinimalRedisClient {
  private url: URL;
  private socket: net.Socket | tls.TLSSocket | null = null;
  private buffer = Buffer.alloc(0);
  private pending: Array<{ resolve: (v: any) => void; reject: (e: Error) => void }> = [];
  private connected = false;
  private connecting: Promise<void> | null = null;
  private closed = false;

  constructor(redisUrl: string) {
    this.url = new URL(redisUrl);
  }

  private encodeCommand(args: string[]): string {
    let out = `*${args.length}\r\n`;
    for (const arg of args) {
      const len = Buffer.byteLength(arg, 'utf8');
      out += `$${len}\r\n${arg}\r\n`;
    }
    return out;
  }

  private tryParseFrame(): { done: boolean; value?: any; error?: Error } {
    const str = this.buffer.toString('utf8');
    const firstCrLf = str.indexOf('\r\n');
    if (firstCrLf === -1) return { done: false };
    const prefix = str[0];
    const header = str.slice(1, firstCrLf);

    if (prefix === '+' || prefix === '-' || prefix === ':') {
      const byteConsumed = Buffer.byteLength(str.slice(0, firstCrLf + 2), 'utf8');
      this.buffer = this.buffer.subarray(byteConsumed);
      if (prefix === '-') return { done: true, error: new Error(header) };
      if (prefix === ':') return { done: true, value: Number(header) };
      return { done: true, value: header };
    }

    if (prefix === '$') {
      const len = Number(header);
      const headerBytes = Buffer.byteLength(str.slice(0, firstCrLf + 2), 'utf8');
      if (len === -1) {
        this.buffer = this.buffer.subarray(headerBytes);
        return { done: true, value: null };
      }
      if (this.buffer.length < headerBytes + len + 2) return { done: false };
      const val = this.buffer.subarray(headerBytes, headerBytes + len).toString('utf8');
      this.buffer = this.buffer.subarray(headerBytes + len + 2);
      return { done: true, value: val };
    }

    if (prefix === '*') {
      const count = Number(header);
      const saved = this.buffer;
      const headerBytes = Buffer.byteLength(str.slice(0, firstCrLf + 2), 'utf8');
      if (count === -1) {
        this.buffer = this.buffer.subarray(headerBytes);
        return { done: true, value: null };
      }
      this.buffer = this.buffer.subarray(headerBytes);
      const items: any[] = [];
      for (let i = 0; i < count; i++) {
        const sub = this.tryParseFrame();
        if (!sub.done) {
          this.buffer = saved;
          return { done: false };
        }
        if (sub.error) return sub;
        items.push(sub.value);
      }
      return { done: true, value: items };
    }

    return { done: false };
  }

  async connect(onPubSubMessage?: (channel: string, payload: string) => void): Promise<void> {
    if (this.connected && this.socket) return;
    if (this.connecting) return this.connecting;

    this.connecting = new Promise<void>((resolve, reject) => {
      const port = Number(this.url.port) || (this.url.protocol === 'rediss:' ? 6380 : 6379);
      const host = this.url.hostname;
      const onConnect = async () => {
        this.connected = true;
        try {
          if (this.url.password) {
            const user = this.url.username ? decodeURIComponent(this.url.username) : '';
            const pass = decodeURIComponent(this.url.password);
            if (user) {
              await this.command(['AUTH', user, pass]);
            } else {
              await this.command(['AUTH', pass]);
            }
          }
          const db = this.url.pathname.replace('/', '').trim();
          if (db && /^\d+$/.test(db)) {
            await this.command(['SELECT', db]);
          }
          resolve();
        } catch (err: any) {
          reject(err);
        }
      };

      const sock =
        this.url.protocol === 'rediss:'
          ? tls.connect({ host, port, servername: host }, onConnect)
          : net.connect({ host, port }, onConnect);

      this.socket = sock;

      sock.on('data', (chunk: Buffer) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        while (true) {
          const frame = this.tryParseFrame();
          if (!frame.done) break;
          if (
            onPubSubMessage &&
            Array.isArray(frame.value) &&
            frame.value[0] === 'message' &&
            frame.value.length >= 3
          ) {
            onPubSubMessage(String(frame.value[1]), String(frame.value[2]));
            continue;
          }
          if (
            onPubSubMessage &&
            Array.isArray(frame.value) &&
            frame.value[0] === 'subscribe' &&
            this.pending.length === 0
          ) {
            continue;
          }
          const next = this.pending.shift();
          if (next) {
            if (frame.error) next.reject(frame.error);
            else next.resolve(frame.value);
          }
        }
      });

      sock.on('error', (err) => {
        this.connected = false;
        while (this.pending.length) {
          this.pending.shift()?.reject(err);
        }
        reject(err);
      });

      sock.on('close', () => {
        this.connected = false;
        this.socket = null;
        this.connecting = null;
        while (this.pending.length) {
          this.pending.shift()?.reject(new Error('Redis socket closed'));
        }
      });
    }).finally(() => {
      this.connecting = null;
    });

    return this.connecting;
  }

  async command(args: string[]): Promise<any> {
    if (this.closed) throw new Error('Redis client closed');
    if (!this.connected || !this.socket) {
      await this.connect();
    }
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      this.socket!.write(this.encodeCommand(args));
    });
  }

  close() {
    this.closed = true;
    try {
      this.socket?.destroy();
    } catch {}
    this.socket = null;
    this.connected = false;
  }
}

// ---------------------------------------------------------------------------
// Cross-Instance Peer Room Coordinator
// Supports:
//   1. Redis Key-Value + Pub/Sub (when REDIS_URL / UPSTASH_REDIS_URL is set)
//   2. Shared Filesystem State + Append-Only Event Stream (default on multi-worker
//      hosts & across server restarts with atomic locking and fs.watch tailing)
// ---------------------------------------------------------------------------
export class PeerRoomCoordinator extends EventEmitter {
  public readonly instanceId: string;
  public readonly stateDir: string;
  public readonly syncMode: 'redis-pubsub' | 'shared-filesystem-ipc';
  private redisUrl: string | null;
  private redisCmd: MinimalRedisClient | null = null;
  private redisSub: MinimalRedisClient | null = null;
  private localCache = new Map<string, StoredPeerRoom>();
  private inProcessMutex = new Map<string, Promise<any>>();
  private eventsFile: string;
  private lastEventOffset = 0;
  private seenEventIds = new Set<string>();
  private watcher: fs.FSWatcher | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private redisReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private redisAvailable = false;

  constructor(options?: { stateDir?: string; redisUrl?: string }) {
    super();
    this.instanceId = `inst_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
    this.stateDir = options?.stateDir || process.env.PEER_STATE_DIR || '/tmp/teachrelay_peer_rooms_v2';
    this.redisUrl = (options?.redisUrl ?? process.env.REDIS_URL ?? process.env.UPSTASH_REDIS_URL ?? '').trim() || null;
    this.syncMode = this.redisUrl ? 'redis-pubsub' : 'shared-filesystem-ipc';
    this.eventsFile = path.join(this.stateDir, 'room_events.ndjson');

    fs.mkdirSync(this.stateDir, { recursive: true });
    if (!fs.existsSync(this.eventsFile)) {
      fs.writeFileSync(this.eventsFile, '', 'utf8');
    } else {
      try {
        this.lastEventOffset = fs.statSync(this.eventsFile).size;
      } catch {
        this.lastEventOffset = 0;
      }
    }

    this.startWatchingFsEvents();
    if (this.redisUrl) {
      void this.initRedis();
    }
  }

  public getEffectiveSyncMode(): string {
    if (this.redisUrl && this.redisAvailable) return 'redis-pubsub';
    if (this.redisUrl && !this.redisAvailable) return 'shared-filesystem-ipc (redis reconnecting)';
    return 'shared-filesystem-ipc';
  }

  private async initRedis() {
    if (!this.redisUrl) return;
    try {
      this.redisCmd = new MinimalRedisClient(this.redisUrl);
      this.redisSub = new MinimalRedisClient(this.redisUrl);
      await this.redisCmd.connect();
      await this.redisSub.connect((channel, payload) => {
        if (channel !== 'teachrelay:peer:events') return;
        try {
          const evt = JSON.parse(payload) as CrossInstanceRoomEvent;
          this.handleRemoteEvent(evt);
        } catch {}
      });
      await this.redisSub.command(['SUBSCRIBE', 'teachrelay:peer:events']);
      this.redisAvailable = true;
    } catch (err: any) {
      console.error('[PeerSync] Redis init failed, using shared-filesystem-ipc:', err?.message);
      this.redisAvailable = false;
      this.redisCmd?.close();
      this.redisSub?.close();
      this.redisCmd = null;
      this.redisSub = null;
      if (!this.redisReconnectTimer) {
        this.redisReconnectTimer = setTimeout(() => {
          this.redisReconnectTimer = null;
          void this.initRedis();
        }, 5000);
      }
    }
  }

  private startWatchingFsEvents() {
    const readNewEvents = () => {
      try {
        const stat = fs.statSync(this.eventsFile);
        if (stat.size < this.lastEventOffset) {
          this.lastEventOffset = 0;
        }
        if (stat.size <= this.lastEventOffset) return;

        const len = stat.size - this.lastEventOffset;
        const fd = fs.openSync(this.eventsFile, 'r');
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, this.lastEventOffset);
        fs.closeSync(fd);
        this.lastEventOffset = stat.size;

        const lines = buf.toString('utf8').split('\n').filter(Boolean);
        for (const line of lines) {
          try {
            const evt = JSON.parse(line) as CrossInstanceRoomEvent;
            this.handleRemoteEvent(evt);
          } catch {}
        }

        // Keep event log bounded (< 2 MB)
        if (stat.size > 2 * 1024 * 1024) {
          try {
            fs.writeFileSync(this.eventsFile, '', 'utf8');
            this.lastEventOffset = 0;
          } catch {}
        }
      } catch {}
    };

    try {
      this.watcher = fs.watch(this.stateDir, (_eventType, filename) => {
        if (!filename || filename === 'room_events.ndjson') {
          readNewEvents();
        }
      });
    } catch {}

    this.pollTimer = setInterval(readNewEvents, 120);
  }

  private handleRemoteEvent(evt: CrossInstanceRoomEvent) {
    if (!evt || evt.originInstanceId === this.instanceId) return;
    if (this.seenEventIds.has(evt.eventId)) return;
    this.seenEventIds.add(evt.eventId);
    if (this.seenEventIds.size > 1000) {
      const first = this.seenEventIds.values().next().value;
      if (first) this.seenEventIds.delete(first);
    }

    const existing = this.localCache.get(evt.roomCode);
    if (!existing || evt.revision >= existing.revision) {
      // Refresh authoritative room snapshot from shared disk/store if available
      const diskRoom = this.readRoomFromDisk(evt.roomCode);
      if (diskRoom && diskRoom.revision >= evt.revision) {
        this.localCache.set(evt.roomCode, diskRoom);
      }
    }
    this.emit('remote-event', evt);
  }

  private roomFilePath(code: string): string {
    return path.join(this.stateDir, `room_${normalizeRoomCode(code)}.json`);
  }

  private lockDirPath(code: string): string {
    return path.join(this.stateDir, `lock_${normalizeRoomCode(code)}`);
  }

  private async acquireDiskLock(code: string): Promise<() => void> {
    const lockDir = this.lockDirPath(code);
    const deadline = Date.now() + 2500;
    while (true) {
      try {
        fs.mkdirSync(lockDir);
        return () => {
          try {
            fs.rmdirSync(lockDir);
          } catch {}
        };
      } catch (err: any) {
        if (err?.code === 'EEXIST') {
          // Break stale lock older than 4 seconds
          try {
            const st = fs.statSync(lockDir);
            if (Date.now() - st.mtimeMs > 4000) {
              fs.rmdirSync(lockDir);
              continue;
            }
          } catch {}
          if (Date.now() > deadline) {
            try {
              fs.rmdirSync(lockDir);
            } catch {}
            fs.mkdirSync(lockDir, { recursive: true });
            return () => {
              try {
                fs.rmdirSync(lockDir);
              } catch {}
            };
          }
          await new Promise((r) => setTimeout(r, 8));
        } else {
          return () => {};
        }
      }
    }
  }

  private readRoomFromDisk(code: string): StoredPeerRoom | null {
    const fp = this.roomFilePath(code);
    try {
      if (!fs.existsSync(fp)) return null;
      const raw = fs.readFileSync(fp, 'utf8');
      if (!raw.trim()) return null;
      return JSON.parse(raw) as StoredPeerRoom;
    } catch {
      return null;
    }
  }

  private writeRoomToDisk(room: StoredPeerRoom) {
    const fp = this.roomFilePath(room.code);
    const tmp = `${fp}.${this.instanceId}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(room), 'utf8');
    fs.renameSync(tmp, fp);
  }

  private async readRoomFromStore(code: string): Promise<StoredPeerRoom | null> {
    const norm = normalizeRoomCode(code);
    if (this.redisUrl && this.redisAvailable && this.redisCmd) {
      try {
        const raw = await this.redisCmd.command(['GET', `teachrelay:room:${norm}`]);
        if (raw) {
          const parsed = JSON.parse(raw) as StoredPeerRoom;
          this.localCache.set(norm, parsed);
          return parsed;
        }
      } catch {
        this.redisAvailable = false;
      }
    }
    const disk = this.readRoomFromDisk(norm);
    if (disk) {
      this.localCache.set(norm, disk);
      return disk;
    }
    return this.localCache.get(norm) || null;
  }

  private async writeRoomToStore(room: StoredPeerRoom): Promise<void> {
    this.localCache.set(room.code, room);
    this.writeRoomToDisk(room);
    if (this.redisUrl && this.redisAvailable && this.redisCmd) {
      try {
        await this.redisCmd.command([
          'SET',
          `teachrelay:room:${room.code}`,
          JSON.stringify(room),
          'EX',
          String(6 * 3600),
        ]);
      } catch {
        this.redisAvailable = false;
      }
    }
  }

  private async publishEvent(evt: CrossInstanceRoomEvent): Promise<void> {
    this.seenEventIds.add(evt.eventId);
    try {
      fs.appendFileSync(this.eventsFile, `${JSON.stringify(evt)}\n`, 'utf8');
      this.lastEventOffset = fs.statSync(this.eventsFile).size;
    } catch {}
    if (this.redisUrl && this.redisAvailable && this.redisCmd) {
      try {
        await this.redisCmd.command(['PUBLISH', 'teachrelay:peer:events', JSON.stringify(evt)]);
      } catch {
        this.redisAvailable = false;
      }
    }
  }

  public async publishDirectEvent(roomCode: string, payload: any): Promise<void> {
    const norm = normalizeRoomCode(roomCode);
    const snap = await this.getRoomSnapshot(norm);
    const event: CrossInstanceRoomEvent = {
      eventId: `evt_${this.instanceId}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      originInstanceId: this.instanceId,
      roomCode: norm,
      revision: snap?.revision || 0,
      payload,
      snapshot: snap || ({} as any),
      createdAt: Date.now(),
    };
    await this.publishEvent(event);
  }

  /**
   * Serializes updates per room both in-process and across local processes
   * so concurrent joins, chats, strokes, and disconnects never race or lose updates.
   */
  public async withRoomMutation<T>(
    rawCode: string,
    options: { createIfMissing?: boolean; defaultTopic?: string; defaultSubject?: string },
    mutator: (room: StoredPeerRoom) => { result: T; broadcastPayload?: any; emitSnapshot?: boolean } | null
  ): Promise<{ room: StoredPeerRoom; snapshot: PeerRoomSnapshot; result: T; event?: CrossInstanceRoomEvent } | null> {
    const code = normalizeRoomCode(rawCode);
    const prev = this.inProcessMutex.get(code) || Promise.resolve();
    let releaseQueue!: () => void;
    const queuePromise = new Promise<void>((r) => {
      releaseQueue = r;
    });
    this.inProcessMutex.set(code, queuePromise);

    await prev.catch(() => {});
    let releaseDisk: () => void = () => {};
    try {
      releaseDisk = await this.acquireDiskLock(code);
      let room = await this.readRoomFromStore(code);
      if (!room) {
        if (!options.createIfMissing) return null;
        room = createInitialRoom(code, options.defaultTopic, options.defaultSubject);
      }

      // Prune participants whose remote instance went silent > 55s
      const staleCutoff = Date.now() - 55_000;
      const beforeCount = room.participants.length;
      const keptParticipants = room.participants.filter(
        (p) => p.instanceId === this.instanceId || p.lastSeenAt >= staleCutoff
      );
      if (keptParticipants.length !== beforeCount) {
        room.participants = keptParticipants;
        const validSet = new Set(keptParticipants.map((p) => p.clientId));
        room.presenterQueue = room.presenterQueue.filter((id) => validSet.has(id));
        if (room.currentPresenterId && !validSet.has(room.currentPresenterId)) {
          room.currentPresenterId = keptParticipants[0]?.clientId || null;
        }
        room.revision += 1;
      }

      const outcome = mutator(room);
      if (!outcome) return null;

      room.revision += 1;
      room.updatedAt = Date.now();
      await this.writeRoomToStore(room);

      const snapshot = toPublicRoomSnapshot(room);
      const payload =
        outcome.broadcastPayload !== undefined
          ? outcome.broadcastPayload
          : outcome.emitSnapshot !== false
          ? { type: 'room:state', state: snapshot }
          : null;

      let event: CrossInstanceRoomEvent | undefined;
      if (payload) {
        event = {
          eventId: `evt_${this.instanceId}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          originInstanceId: this.instanceId,
          roomCode: room.code,
          revision: room.revision,
          payload,
          snapshot,
          createdAt: Date.now(),
        };
        await this.publishEvent(event);
      }

      return { room, snapshot, result: outcome.result, event };
    } finally {
      releaseDisk();
      releaseQueue();
      if (this.inProcessMutex.get(code) === queuePromise) {
        this.inProcessMutex.delete(code);
      }
    }
  }

  public async getRoomSnapshot(rawCode: string): Promise<PeerRoomSnapshot | null> {
    const room = await this.readRoomFromStore(normalizeRoomCode(rawCode));
    return room ? toPublicRoomSnapshot(room) : null;
  }

  public async listActiveRooms(): Promise<
    Array<{ code: string; topic: string; subject: string; participantCount: number; updatedAt: number }>
  > {
    const results = new Map<
      string,
      { code: string; topic: string; subject: string; participantCount: number; updatedAt: number }
    >();

    const staleCutoff = Date.now() - 55_000;
    try {
      const files = fs.readdirSync(this.stateDir);
      for (const f of files) {
        if (!f.startsWith('room_') || !f.endsWith('.json')) continue;
        try {
          const room = JSON.parse(fs.readFileSync(path.join(this.stateDir, f), 'utf8')) as StoredPeerRoom;
          const active = (room.participants || []).filter(
            (p) => p.instanceId === this.instanceId || p.lastSeenAt >= staleCutoff
          );
          if (active.length > 0) {
            results.set(room.code, {
              code: room.code,
              topic: room.topic,
              subject: room.subject,
              participantCount: active.length,
              updatedAt: room.updatedAt,
            });
          } else if (Date.now() - (room.updatedAt || 0) > 60 * 60 * 1000) {
            // Garbage-collect abandoned empty rooms after 1 hour
            try {
              fs.unlinkSync(path.join(this.stateDir, f));
            } catch {}
          }
        } catch {}
      }
    } catch {}

    return Array.from(results.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  public destroy() {
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {}
      this.watcher = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.redisReconnectTimer) {
      clearTimeout(this.redisReconnectTimer);
      this.redisReconnectTimer = null;
    }
    this.redisCmd?.close();
    this.redisSub?.close();
  }
}

import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import dotenv from 'dotenv';
import { PairingEngine, type PairingEngineOptions } from './src/server/pairingEngine.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const ID_REGEX = /^[a-zA-Z0-9_\-]{1,128}$/;

interface PrivacySettings {
  privacyLastSeen: 'everyone' | 'contacts' | 'nobody';
  privacyPhoto: 'everyone' | 'contacts' | 'nobody';
  privacyAbout: 'everyone' | 'contacts' | 'nobody';
  privacyCalls: 'everyone' | 'contacts' | 'silence_unknown';
  readReceipts: boolean;
}

interface UserSessionRecord {
  uid: string;
  paksapCode: string;
  displayName: string;
  keyFingerprint: string;
  identityKeyPub: string;
  ecdhKeyPub: string;
  privacy: PrivacySettings;
  contacts: Set<string>;
  blocked: Set<string>;
  lastSeenAt: number;
  sockets: Set<WebSocket>;
}

interface RoomPeer {
  peerId: string;
  displayName: string;
  ecdhKeyPub: string;
  identityKeyPub: string;
  keyFingerprint: string;
  ws: WebSocket;
}

const users = new Map<string, UserSessionRecord>();
const rooms = new Map<string, Map<string, RoomPeer>>();
const socketToUid = new Map<WebSocket, string>();
const socketToDeviceId = new Map<WebSocket, string>();
const pairingSockets = new Map<string, Set<WebSocket>>();
const socketToRoom = new Map<WebSocket, { roomId: string; peerId: string }>();

function safeSend(ws: WebSocket, payload: unknown) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function sendToUser(uid: string, payload: unknown) {
  const user = users.get(uid);
  if (!user) return false;
  let delivered = false;
  for (const sock of user.sockets) {
    if (sock.readyState === WebSocket.OPEN) {
      sock.send(JSON.stringify(payload));
      delivered = true;
    }
  }
  return delivered;
}

function isBlockedEitherWay(uidA: string, uidB: string): boolean {
  const userA = users.get(uidA);
  const userB = users.get(uidB);
  if (userA && userA.blocked.has(uidB)) return true;
  if (userB && userB.blocked.has(uidA)) return true;
  return false;
}

function canViewPresence(viewerUid: string, target: UserSessionRecord): boolean {
  if (isBlockedEitherWay(viewerUid, target.uid)) return false;
  if (target.privacy.privacyLastSeen === 'nobody') return false;
  if (target.privacy.privacyLastSeen === 'contacts') {
    return target.contacts.has(viewerUid);
  }
  return true;
}

function broadcastPresenceToContacts(targetUid: string) {
  const target = users.get(targetUid);
  if (!target) return;
  const isOnline = target.sockets.size > 0;

  for (const [viewerUid] of users.entries()) {
    if (viewerUid === targetUid) continue;
    const allowed = canViewPresence(viewerUid, target);
    sendToUser(viewerUid, {
      type: 'presence:update',
      uid: targetUid,
      online: allowed ? isOnline : false,
      lastSeenAt: allowed ? target.lastSeenAt : null,
      hidden: !allowed,
    });
  }
}

export async function createPaksapApp(pairingOptions: Partial<PairingEngineOptions> = {}) {
  const app = express();
  app.use(express.json({ limit: '128kb' }));

  const pairingEngine = new PairingEngine({
    ...pairingOptions,
    onPairingStatusPush: (pairingId, payload) => {
      const sockets = pairingSockets.get(pairingId);
      if (!sockets) return;
      for (const s of sockets) {
        safeSend(s, payload);
      }
    },
    onDeviceRevokedPush: (uid, deviceId) => {
      const user = users.get(uid);
      if (!user) return;
      for (const sock of Array.from(user.sockets)) {
        if (socketToDeviceId.get(sock) === deviceId) {
          safeSend(sock, { type: 'session:revoked', deviceId });
          sock.close(4001, 'Device session revoked');
          user.sockets.delete(sock);
          socketToUid.delete(sock);
          socketToDeviceId.delete(sock);
        }
      }
      // Notify remaining active devices (e.g. mobile/other PCs) to refresh device list
      sendToUser(uid, { type: 'devices:updated' });
    },
    onSnapshotUpdatedPush: (uid, targetDeviceId, encryptedSnapshot) => {
      const user = users.get(uid);
      if (!user) return;
      for (const sock of user.sockets) {
        if (socketToDeviceId.get(sock) === targetDeviceId) {
          safeSend(sock, { type: 'linked:snapshot', encryptedSnapshot });
        }
      }
    },
  });

  app.use('/api', pairingEngine.router());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'paksap-signaling' });
  });

  app.get('/api/ice-servers', (_req, res) => {
    res.json({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
      ],
    });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 131072 });

  wss.on('connection', (ws: WebSocket) => {
    ws.on('message', async (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';

      if (type === 'pairing:subscribe') {
        const pid = typeof msg.pairingId === 'string' ? msg.pairingId : '';
        const bind = typeof msg.browserBindToken === 'string' ? msg.browserBindToken : '';
        if (!pid || !pairingEngine.validatePairingSocketBind(pid, bind)) {
          return;
        }
        let set = pairingSockets.get(pid);
        if (!set) {
          set = new Set();
          pairingSockets.set(pid, set);
        }
        set.add(ws);
        return;
      }

      if (type === 'auth:register') {
        // If registering as a linked PC session, strictly validate the HMAC session token
        const pcToken = typeof msg.pcSessionToken === 'string' ? msg.pcSessionToken : '';
        let uid = typeof msg.uid === 'string' && ID_REGEX.test(msg.uid) ? msg.uid : '';
        let deviceId = typeof msg.deviceId === 'string' && ID_REGEX.test(msg.deviceId) ? msg.deviceId : '';

        if (pcToken) {
          const verifiedSession = pairingEngine.verifyPcSessionToken(pcToken);
          if (!verifiedSession) {
            safeSend(ws, { type: 'session:revoked', reason: 'Invalid or expired PC session' });
            ws.close(4001, 'Session invalid');
            return;
          }
          uid = verifiedSession.uid;
          deviceId = verifiedSession.deviceId;
        } else if (!uid) {
          return;
        }

        const existing = users.get(uid);
        const privacyInput = (msg.privacy && typeof msg.privacy === 'object' ? msg.privacy : {}) as Partial<PrivacySettings>;
        const privacy: PrivacySettings = {
          privacyLastSeen:
            privacyInput.privacyLastSeen === 'contacts' || privacyInput.privacyLastSeen === 'nobody'
              ? privacyInput.privacyLastSeen
              : 'everyone',
          privacyPhoto:
            privacyInput.privacyPhoto === 'contacts' || privacyInput.privacyPhoto === 'nobody'
              ? privacyInput.privacyPhoto
              : 'everyone',
          privacyAbout:
            privacyInput.privacyAbout === 'contacts' || privacyInput.privacyAbout === 'nobody'
              ? privacyInput.privacyAbout
              : 'everyone',
          privacyCalls:
            privacyInput.privacyCalls === 'contacts' || privacyInput.privacyCalls === 'silence_unknown'
              ? privacyInput.privacyCalls
              : 'everyone',
          readReceipts: typeof privacyInput.readReceipts === 'boolean' ? privacyInput.readReceipts : true,
        };

        const contactsArr = Array.isArray(msg.contacts)
          ? msg.contacts.filter((c): c is string => typeof c === 'string' && ID_REGEX.test(c))
          : [];
        const blockedArr = Array.isArray(msg.blocked)
          ? msg.blocked.filter((b): b is string => typeof b === 'string' && ID_REGEX.test(b))
          : [];

        const record: UserSessionRecord = existing ?? {
          uid,
          paksapCode: typeof msg.paksapCode === 'string' ? msg.paksapCode.slice(0, 24) : '',
          displayName: typeof msg.displayName === 'string' ? msg.displayName.slice(0, 64) : 'Paksap User',
          keyFingerprint: typeof msg.keyFingerprint === 'string' ? msg.keyFingerprint.slice(0, 128) : '',
          identityKeyPub: typeof msg.identityKeyPub === 'string' ? msg.identityKeyPub.slice(0, 512) : '',
          ecdhKeyPub: typeof msg.ecdhKeyPub === 'string' ? msg.ecdhKeyPub.slice(0, 512) : '',
          privacy,
          contacts: new Set(contactsArr),
          blocked: new Set(blockedArr),
          lastSeenAt: Date.now(),
          sockets: new Set(),
        };

        record.paksapCode = typeof msg.paksapCode === 'string' ? msg.paksapCode.slice(0, 24) : record.paksapCode;
        record.displayName = typeof msg.displayName === 'string' ? msg.displayName.slice(0, 64) : record.displayName;
        record.keyFingerprint = typeof msg.keyFingerprint === 'string' ? msg.keyFingerprint.slice(0, 128) : record.keyFingerprint;
        record.identityKeyPub = typeof msg.identityKeyPub === 'string' ? msg.identityKeyPub.slice(0, 512) : record.identityKeyPub;
        record.ecdhKeyPub = typeof msg.ecdhKeyPub === 'string' ? msg.ecdhKeyPub.slice(0, 512) : record.ecdhKeyPub;
        record.privacy = privacy;
        record.contacts = new Set(contactsArr);
        record.blocked = new Set(blockedArr);
        record.lastSeenAt = Date.now();
        record.sockets.add(ws);

        users.set(uid, record);
        socketToUid.set(ws, uid);
        if (deviceId) {
          socketToDeviceId.set(ws, deviceId);
        }

        safeSend(ws, { type: 'auth:ready', uid, deviceId });
        broadcastPresenceToContacts(uid);
        return;
      }

      // E2EE Room Link Mode (works for direct 2-tab / cross-device encrypted call rooms)
      if (type === 'room:join') {
        const roomId = typeof msg.roomId === 'string' && ID_REGEX.test(msg.roomId) ? msg.roomId : '';
        const peerId = typeof msg.peerId === 'string' && ID_REGEX.test(msg.peerId) ? msg.peerId : '';
        if (!roomId || !peerId) return;

        let room = rooms.get(roomId);
        if (!room) {
          room = new Map();
          rooms.set(roomId, room);
        }

        const peer: RoomPeer = {
          peerId,
          displayName: typeof msg.displayName === 'string' ? msg.displayName.slice(0, 64) : 'Guest Peer',
          ecdhKeyPub: typeof msg.ecdhKeyPub === 'string' ? msg.ecdhKeyPub.slice(0, 512) : '',
          identityKeyPub: typeof msg.identityKeyPub === 'string' ? msg.identityKeyPub.slice(0, 512) : '',
          keyFingerprint: typeof msg.keyFingerprint === 'string' ? msg.keyFingerprint.slice(0, 128) : '',
          ws,
        };

        const existingPeers = Array.from(room.values()).map((p) => ({
          peerId: p.peerId,
          displayName: p.displayName,
          ecdhKeyPub: p.ecdhKeyPub,
          identityKeyPub: p.identityKeyPub,
          keyFingerprint: p.keyFingerprint,
        }));

        room.set(peerId, peer);
        socketToRoom.set(ws, { roomId, peerId });

        safeSend(ws, { type: 'room:peers', roomId, peers: existingPeers });
        for (const other of room.values()) {
          if (other.peerId !== peerId) {
            safeSend(other.ws, {
              type: 'room:peer_joined',
              roomId,
              peer: {
                peerId: peer.peerId,
                displayName: peer.displayName,
                ecdhKeyPub: peer.ecdhKeyPub,
                identityKeyPub: peer.identityKeyPub,
                keyFingerprint: peer.keyFingerprint,
              },
            });
          }
        }
        return;
      }

      if (type === 'room:signal') {
        const ctx = socketToRoom.get(ws);
        if (!ctx) return;
        const room = rooms.get(ctx.roomId);
        if (!room) return;
        const targetPeerId = typeof msg.targetPeerId === 'string' ? msg.targetPeerId : '';
        const target = room.get(targetPeerId);
        if (!target) return;
        safeSend(target.ws, {
          type: 'room:signal',
          roomId: ctx.roomId,
          fromPeerId: ctx.peerId,
          signal: msg.signal,
        });
        return;
      }

      if (type === 'room:leave') {
        const ctx = socketToRoom.get(ws);
        if (!ctx) return;
        const room = rooms.get(ctx.roomId);
        if (room) {
          room.delete(ctx.peerId);
          for (const other of room.values()) {
            safeSend(other.ws, { type: 'room:peer_left', roomId: ctx.roomId, peerId: ctx.peerId });
          }
          if (room.size === 0) rooms.delete(ctx.roomId);
        }
        socketToRoom.delete(ws);
        return;
      }

      // Authenticated User Events
      const senderUid = socketToUid.get(ws);
      if (!senderUid) return;
      const sender = users.get(senderUid);
      if (!sender) return;

      if (type === 'block:sync') {
        const blockedArr = Array.isArray(msg.blocked)
          ? msg.blocked.filter((b): b is string => typeof b === 'string' && ID_REGEX.test(b))
          : [];
        sender.blocked = new Set(blockedArr);
        broadcastPresenceToContacts(senderUid);
        return;
      }

      if (type === 'contacts:sync') {
        const contactsArr = Array.isArray(msg.contacts)
          ? msg.contacts.filter((c): c is string => typeof c === 'string' && ID_REGEX.test(c))
          : [];
        sender.contacts = new Set(contactsArr);
        broadcastPresenceToContacts(senderUid);
        return;
      }

      if (type === 'privacy:sync') {
        const p = (msg.privacy && typeof msg.privacy === 'object' ? msg.privacy : {}) as Partial<PrivacySettings>;
        sender.privacy = {
          privacyLastSeen:
            p.privacyLastSeen === 'contacts' || p.privacyLastSeen === 'nobody' ? p.privacyLastSeen : 'everyone',
          privacyPhoto: p.privacyPhoto === 'contacts' || p.privacyPhoto === 'nobody' ? p.privacyPhoto : 'everyone',
          privacyAbout: p.privacyAbout === 'contacts' || p.privacyAbout === 'nobody' ? p.privacyAbout : 'everyone',
          privacyCalls:
            p.privacyCalls === 'contacts' || p.privacyCalls === 'silence_unknown' ? p.privacyCalls : 'everyone',
          readReceipts: typeof p.readReceipts === 'boolean' ? p.readReceipts : true,
        };
        broadcastPresenceToContacts(senderUid);
        return;
      }

      if (type === 'presence:query') {
        const targetUid = typeof msg.targetUid === 'string' && ID_REGEX.test(msg.targetUid) ? msg.targetUid : '';
        if (!targetUid) return;
        const target = users.get(targetUid);
        if (!target) {
          safeSend(ws, { type: 'presence:update', uid: targetUid, online: false, lastSeenAt: null, hidden: true });
          return;
        }
        const allowed = canViewPresence(senderUid, target);
        safeSend(ws, {
          type: 'presence:update',
          uid: targetUid,
          online: allowed ? target.sockets.size > 0 : false,
          lastSeenAt: allowed ? target.lastSeenAt : null,
          hidden: !allowed,
        });
        return;
      }

      const targetUid = typeof msg.targetUid === 'string' && ID_REGEX.test(msg.targetUid) ? msg.targetUid : '';
      if (!targetUid) return;

      // WhatsApp Blocking Gate: drop all signaling, messages, typing, receipts, calls silently if blocked
      if (isBlockedEitherWay(senderUid, targetUid)) {
        return;
      }

      if (type === 'typing:send') {
        sendToUser(targetUid, {
          type: 'typing:update',
          fromUid: senderUid,
          isTyping: Boolean(msg.isTyping),
        });
        return;
      }

      if (type === 'chat:envelope') {
        const delivered = sendToUser(targetUid, {
          type: 'chat:envelope',
          fromUid: senderUid,
          envelope: msg.envelope,
        });
        if (delivered) {
          sendToUser(senderUid, {
            type: 'receipt:update',
            fromUid: targetUid,
            msgId: msg.msgId,
            status: 'delivered',
          });
        }
        return;
      }

      if (type === 'receipt:update') {
        const status = msg.status === 'read' ? 'read' : 'delivered';
        const target = users.get(targetUid);
        if (status === 'read' && (!sender.privacy.readReceipts || (target && !target.privacy.readReceipts))) {
          return;
        }
        sendToUser(targetUid, {
          type: 'receipt:update',
          fromUid: senderUid,
          msgId: msg.msgId,
          status,
        });
        return;
      }

      if (type === 'call:offer') {
        const target = users.get(targetUid);
        if (target && target.privacy.privacyCalls === 'silence_unknown' && !target.contacts.has(senderUid)) {
          sendToUser(targetUid, {
            type: 'call:silenced_unknown',
            fromUid: senderUid,
            fromName: sender.displayName,
            mediaType: msg.mediaType === 'video' ? 'video' : 'audio',
          });
          return;
        }
        if (target && target.privacy.privacyCalls === 'contacts' && !target.contacts.has(senderUid)) {
          return;
        }
        sendToUser(targetUid, {
          type: 'call:incoming',
          callId: msg.callId,
          fromUid: senderUid,
          fromName: sender.displayName,
          fromCode: sender.paksapCode,
          mediaType: msg.mediaType === 'video' ? 'video' : 'audio',
          sdp: msg.sdp,
          ephemeralCallPub: msg.ephemeralCallPub,
          signature: msg.signature,
          identityKeyPub: sender.identityKeyPub,
        });
        return;
      }

      if (
        type === 'call:answer' ||
        type === 'call:ice' ||
        type === 'call:hangup' ||
        type === 'call:decline' ||
        type === 'call:busy' ||
        type === 'call:media_state' ||
        type === 'call:upgrade_video'
      ) {
        sendToUser(targetUid, {
          ...msg,
          fromUid: senderUid,
        });
      }
    });

    ws.on('close', () => {
      const uid = socketToUid.get(ws);
      if (uid) {
        socketToUid.delete(ws);
        socketToDeviceId.delete(ws);
        const rec = users.get(uid);
        if (rec) {
          rec.sockets.delete(ws);
          rec.lastSeenAt = Date.now();
          broadcastPresenceToContacts(uid);
        }
      }
      for (const [pid, set] of pairingSockets.entries()) {
        if (set.has(ws)) {
          set.delete(ws);
          if (set.size === 0) pairingSockets.delete(pid);
        }
      }
      const roomCtx = socketToRoom.get(ws);
      if (roomCtx) {
        socketToRoom.delete(ws);
        const room = rooms.get(roomCtx.roomId);
        if (room) {
          room.delete(roomCtx.peerId);
          for (const other of room.values()) {
            safeSend(other.ws, { type: 'room:peer_left', roomId: roomCtx.roomId, peerId: roomCtx.peerId });
          }
          if (room.size === 0) rooms.delete(roomCtx.roomId);
        }
      }
    });
  });

  return { app, server, wss, pairingEngine };
}

async function startServer() {
  const { app, server } = await createPaksapApp();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Paksap E2EE server running on http://0.0.0.0:${PORT}`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  startServer().catch((err) => {
    console.error('Failed to start Paksap server:', err);
    process.exit(1);
  });
}

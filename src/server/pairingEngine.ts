import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Request, Response, Router } from 'express';
import express from 'express';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const ID_REGEX = /^[a-zA-Z0-9_\-]{1,128}$/;

export interface PairingCreateInput {
  pcDeviceId: string;
  deviceName: string;
  deviceType: 'desktop' | 'tablet' | 'web';
  browser: string;
  pcEcdhPub: string;
  pcSignPub: string;
  pcFingerprint: string;
  approxLocation?: string;
}

export interface PairingRequestRecord {
  pairingId: string;
  challenge: string;
  browserBindToken: string;
  pcDeviceId: string;
  deviceName: string;
  deviceType: 'desktop' | 'tablet' | 'web';
  browser: string;
  approxLocation: string;
  pcEcdhPub: string;
  pcSignPub: string;
  pcFingerprint: string;
  status: 'pending' | 'scanned' | 'approved' | 'rejected' | 'expired';
  scannedByUid: string | null;
  approvedByUid: string | null;
  consumed: boolean;
  sessionClaimed: boolean;
  processing: boolean;
  createdAt: number;
  expiresAt: number;
  // Single-use encrypted key material relayed from Mobile -> PC (zero-knowledge to server)
  wrappedKeyBundle?: string;
  encryptedSnapshot?: string;
  mobileEcdhPub?: string;
  mobileSignPub?: string;
  mobileProfile?: Record<string, unknown>;
  issuedPcToken?: string;
  issuedSessionExpiresAt?: number;
}

export interface LinkedDeviceRecord {
  deviceId: string;
  ownerId: string;
  deviceName: string;
  deviceType: 'mobile' | 'desktop' | 'tablet' | 'web';
  browser: string;
  approxLocation: string;
  deviceEcdhPub: string;
  deviceSignPub: string;
  deviceFingerprint: string;
  status: 'active' | 'revoked' | 'expired';
  isPrimary: boolean;
  linkedAt: number;
  lastActiveAt: number;
}

export interface LinkedSessionRecord {
  sessionId: string;
  uid: string;
  deviceId: string;
  issuedAt: number;
  expiresAt: number;
  lastActiveAt: number;
  revoked: boolean;
}

export interface PairingEngineOptions {
  pairingTtlMs?: number;
  sessionTtlMs?: number;
  sessionSecret?: string;
  verifyFirebaseIdToken?: (idToken: string) => Promise<{ uid: string; email?: string; emailVerified?: boolean }>;
  onPairingStatusPush?: (pairingId: string, payload: Record<string, unknown>) => void;
  onDeviceRevokedPush?: (uid: string, deviceId: string) => void;
  onSnapshotUpdatedPush?: (uid: string, targetDeviceId: string, encryptedSnapshot: string) => void;
}

function safeCompare(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function loadFirebaseProjectId(): string | null {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) return null;
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { projectId?: string };
    if (!raw.projectId || raw.projectId === 'remixed-project-id') return null;
    return raw.projectId;
  } catch {
    return null;
  }
}

function defaultVerifyFirebaseIdToken() {
  const projectId = loadFirebaseProjectId();
  if (projectId) {
    const app = getApps().length ? getApp() : initializeApp({ projectId });
    const adminAuth = getAuth(app);
    return async (idToken: string) => {
      const decoded = await adminAuth.verifyIdToken(idToken);
      return {
        uid: decoded.uid,
        email: decoded.email,
        emailVerified: decoded.email_verified,
      };
    };
  }
  return async () => {
    throw new Error('Firebase projectId not configured');
  };
}

export class PairingEngine {
  readonly pairingTtlMs: number;
  readonly sessionTtlMs: number;
  private readonly sessionSecret: string;
  private readonly verifyFirebaseToken: (
    idToken: string
  ) => Promise<{ uid: string; email?: string; emailVerified?: boolean }>;
  private readonly options: PairingEngineOptions;

  private readonly pairings = new Map<string, PairingRequestRecord>();
  private readonly devicesByUser = new Map<string, Map<string, LinkedDeviceRecord>>();
  private readonly linkedSessions = new Map<string, LinkedSessionRecord>();
  private readonly revokedDeviceIds = new Set<string>();
  private readonly rateBuckets = new Map<string, number[]>();

  constructor(options: PairingEngineOptions = {}) {
    this.pairingTtlMs = options.pairingTtlMs ?? 90_000;
    this.sessionTtlMs =
      options.sessionTtlMs ??
      (Number(process.env.PAKSAP_LINKED_SESSION_TTL_MS) > 0
        ? Number(process.env.PAKSAP_LINKED_SESSION_TTL_MS)
        : 3_600_000);
    const configuredSecret = options.sessionSecret || process.env.PAKSAP_SESSION_SECRET;
    if (process.env.NODE_ENV === 'production' && (!configuredSecret || configuredSecret.length < 32)) {
      throw new Error(
        'PAKSAP_SESSION_SECRET must be configured with at least 32 characters in production.'
      );
    }
    this.sessionSecret = configuredSecret || crypto.randomBytes(32).toString('hex');
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'Paksap QR pairing is not production-ready: pairing requests, linked devices, sessions, and revocations currently use in-memory Maps. Configure a transactional persistent store before production deployment.'
      );
    }
    this.verifyFirebaseToken = options.verifyFirebaseIdToken ?? defaultVerifyFirebaseIdToken();
    this.options = options;
  }

  private checkRateLimit(bucketKey: string, maxHits: number, windowMs: number): boolean {
    const now = Date.now();
    const hits = (this.rateBuckets.get(bucketKey) || []).filter((ts) => now - ts < windowMs);
    if (hits.length >= maxHits) {
      this.rateBuckets.set(bucketKey, hits);
      return false;
    }
    hits.push(now);
    this.rateBuckets.set(bucketKey, hits);
    return true;
  }

  private getClientIp(req: Request): string {
    const fwd = req.headers['x-forwarded-for'];
    // Do not trust a caller-supplied X-Forwarded-For value here: clients can
    // forge it unless the Express proxy chain is configured and trusted.
    // Use Express's resolved address; configure `trust proxy` at deployment
    // only for the exact trusted proxy topology.
    return req.ip || req.socket.remoteAddress || 'unknown';
  }

  private inferApproxLocation(req: Request, clientHint?: string): string {
    const country = req.headers['cf-ipcountry'] || req.headers['x-appengine-country'];
    const city = req.headers['x-appengine-city'];
    if (typeof city === 'string' && typeof country === 'string' && city && country) {
      return `${city}, ${country}`.slice(0, 64);
    }
    if (typeof country === 'string' && country && country !== 'ZZ') {
      return `Region ${country}`.slice(0, 64);
    }
    if (clientHint && typeof clientHint === 'string') {
      return clientHint.replace(/[^\w\s,.\-\/]/g, '').slice(0, 64) || 'Browser Session';
    }
    return 'Browser Session';
  }

  private mintPcSessionToken(session: LinkedSessionRecord): string {
    const payload = Buffer.from(
      JSON.stringify({
        sid: session.sessionId,
        uid: session.uid,
        did: session.deviceId,
        iat: session.issuedAt,
        exp: session.expiresAt,
      })
    ).toString('base64url');

    const sig = crypto
      .createHmac('sha256', this.sessionSecret)
      .update(payload)
      .digest('base64url');
    return `paksap_pc.${payload}.${sig}`;
  }

  verifyPcSessionToken(token: string): LinkedSessionRecord | null {
    if (!token || !token.startsWith('paksap_pc.')) return null;

    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const [, payloadB64, sigB64] = parts;
    if (!payloadB64 || !sigB64) return null;

    const expectedSig = crypto
      .createHmac('sha256', this.sessionSecret)
      .update(payloadB64)
      .digest('base64url');

    if (!safeCompare(sigB64, expectedSig)) return null;

    let decoded: {
      sid?: string;
      uid?: string;
      did?: string;
      iat?: number;
      exp?: number;
    };

    try {
      decoded = JSON.parse(
        Buffer.from(payloadB64, 'base64url').toString('utf8')
      );
    } catch {
      return null;
    }

    if (
      !decoded.sid ||
      !decoded.uid ||
      !decoded.did ||
      !Number.isFinite(decoded.exp) ||
      !Number.isFinite(decoded.iat)
    ) {
      return null;
    }

    const session = this.linkedSessions.get(decoded.sid);
    if (!session) return null;

    if (
      session.sessionId !== decoded.sid ||
      session.uid !== decoded.uid ||
      session.deviceId !== decoded.did ||
      session.issuedAt !== decoded.iat ||
      session.expiresAt !== decoded.exp
    ) {
      return null;
    }

    if (
      session.revoked ||
      this.revokedDeviceIds.has(`${session.uid}:${session.deviceId}`)
    ) {
      return null;
    }

    const now = Date.now();

    if (now >= session.expiresAt) {
      this.markDeviceExpired(session.uid, session.deviceId);
      return null;
    }

    session.lastActiveAt = now;

    const userMap = this.devicesByUser.get(session.uid);
    const dev = userMap?.get(session.deviceId);

    if (dev && dev.status === 'active') {
      dev.lastActiveAt = now;
    }

    return session;
  }

  private markDeviceExpired(uid: string, deviceId: string) {
    const dev = this.devicesByUser.get(uid)?.get(deviceId);
    if (dev && dev.status === 'active') {
      dev.status = 'expired';
    }
  }

  async authenticateBearer(
    authHeader: string | undefined
  ): Promise<{ uid: string; authType: 'firebase' | 'linked_pc'; deviceId?: string; sessionId?: string } | null> {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice(7).trim();
    if (!token) return null;

    if (token.startsWith('paksap_pc.')) {
      const session = this.verifyPcSessionToken(token);
      if (!session) return null;
      return {
        uid: session.uid,
        authType: 'linked_pc',
        deviceId: session.deviceId,
        sessionId: session.sessionId,
      };
    }

    try {
      const decoded = await this.verifyFirebaseToken(token);
      if (!decoded.uid || !ID_REGEX.test(decoded.uid)) return null;
      return { uid: decoded.uid, authType: 'firebase' };
    } catch {
      return null;
    }
  }

  private getOrCreateUserDevices(uid: string): Map<string, LinkedDeviceRecord> {
    let map = this.devicesByUser.get(uid);
    if (!map) {
      map = new Map();
      this.devicesByUser.set(uid, map);
    }
    return map;
  }

  listUserDevices(uid: string, currentDeviceId?: string): Array<LinkedDeviceRecord & { isCurrent: boolean }> {
    const now = Date.now();
    const map = this.getOrCreateUserDevices(uid);
    const result: Array<LinkedDeviceRecord & { isCurrent: boolean }> = [];
    for (const dev of map.values()) {
      // Refresh expired status if all sessions for non-primary device expired
      if (!dev.isPrimary && dev.status === 'active') {
        const hasLiveSession = Array.from(this.linkedSessions.values()).some(
          (s) => s.uid === uid && s.deviceId === dev.deviceId && !s.revoked && s.expiresAt > now
        );
        if (!hasLiveSession) {
          dev.status = 'expired';
        }
      }
      result.push({
        ...dev,
        isCurrent: Boolean(currentDeviceId && dev.deviceId === currentDeviceId),
      });
    }
    return result.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || b.linkedAt - a.linkedAt);
  }

  createPairingRequest(
    input: PairingCreateInput,
    approxLocation: string
  ): {
    pairingId: string;
    challenge: string;
    browserBindToken: string;
    expiresAt: number;
    qrPayload: string;
  } {
    const pairingId = crypto.randomUUID();
    const challenge = crypto.randomBytes(24).toString('base64url');
    const browserBindToken = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    const expiresAt = now + this.pairingTtlMs;

    const record: PairingRequestRecord = {
      pairingId,
      challenge,
      browserBindToken,
      pcDeviceId: input.pcDeviceId,
      deviceName: input.deviceName.slice(0, 64),
      deviceType: input.deviceType,
      browser: input.browser.slice(0, 64),
      approxLocation: approxLocation.slice(0, 64),
      pcEcdhPub: input.pcEcdhPub.slice(0, 512),
      pcSignPub: input.pcSignPub.slice(0, 512),
      pcFingerprint: input.pcFingerprint.slice(0, 128),
      status: 'pending',
      scannedByUid: null,
      approvedByUid: null,
      consumed: false,
      sessionClaimed: false,
      processing: false,
      createdAt: now,
      expiresAt,
    };

    this.pairings.set(pairingId, record);

    // QR code contains ONLY pairing identifier, ephemeral challenge, and PC public key.
    // Zero passwords, zero Firebase tokens, zero private keys, zero browserBindToken.
    const qrPayload = JSON.stringify({
      v: 1,
      app: 'paksap-link',
      pid: pairingId,
      ch: challenge,
      pub: record.pcEcdhPub,
      fp: record.pcFingerprint,
    });

    return { pairingId, challenge, browserBindToken, expiresAt, qrPayload };
  }

  revokeDevice(uid: string, deviceId: string): boolean {
    const key = `${uid}:${deviceId}`;
    this.revokedDeviceIds.add(key);
    const dev = this.devicesByUser.get(uid)?.get(deviceId);
    if (dev) {
      dev.status = 'revoked';
    }
    let revokedCount = 0;
    for (const session of this.linkedSessions.values()) {
      if (session.uid === uid && session.deviceId === deviceId && !session.revoked) {
        session.revoked = true;
        revokedCount += 1;
      }
    }
    this.options.onDeviceRevokedPush?.(uid, deviceId);
    return Boolean(dev) || revokedCount > 0;
  }

  validatePairingSocketBind(pairingId: string, bindToken: string): boolean {
    const rec = this.pairings.get(pairingId);
    if (!rec) return false;
    return safeCompare(rec.browserBindToken, bindToken);
  }

  router(): Router {
    const router = express.Router();

    // 1. PC initiates a new QR pairing request (unauthenticated PC, rate-limited)
    router.post('/pairing/create', (req: Request, res: Response) => {
      const ip = this.getClientIp(req);
      if (!this.checkRateLimit(`create:${ip}`, 25, 300_000)) {
        res.status(429).json({ error: 'Too many pairing requests. Wait a moment before refreshing.' });
        return;
      }

      const body = (req.body || {}) as Partial<PairingCreateInput>;
      if (
        !body.pcDeviceId ||
        !ID_REGEX.test(body.pcDeviceId) ||
        !body.pcEcdhPub ||
        typeof body.pcEcdhPub !== 'string' ||
        body.pcEcdhPub.length < 32 ||
        body.pcEcdhPub.length > 512 ||
        !body.pcSignPub ||
        typeof body.pcSignPub !== 'string' ||
        body.pcSignPub.length < 32 ||
        body.pcSignPub.length > 512 ||
        !body.pcFingerprint ||
        typeof body.pcFingerprint !== 'string'
      ) {
        res.status(400).json({ error: 'Invalid PC cryptographic device metadata.' });
        return;
      }

      const approxLocation = this.inferApproxLocation(req, body.approxLocation);
      const created = this.createPairingRequest(
        {
          pcDeviceId: body.pcDeviceId,
          deviceName: typeof body.deviceName === 'string' && body.deviceName.trim() ? body.deviceName.trim() : 'Desktop PC',
          deviceType:
            body.deviceType === 'tablet' || body.deviceType === 'web' ? body.deviceType : 'desktop',
          browser: typeof body.browser === 'string' && body.browser.trim() ? body.browser.trim() : 'Web Browser',
          pcEcdhPub: body.pcEcdhPub,
          pcSignPub: body.pcSignPub,
          pcFingerprint: body.pcFingerprint,
        },
        approxLocation
      );

      res.json(created);
    });

    // 2. Mobile inspects a scanned QR pairing request (requires valid Firebase ID Token)
    router.get('/pairing/inspect', async (req: Request, res: Response) => {
      const ip = this.getClientIp(req);
      if (!this.checkRateLimit(`inspect:${ip}`, 20, 60_000)) {
        res.status(429).json({ error: 'Rate limit exceeded.' });
        return;
      }

      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith('Bearer ')) {
        res.status(401).json({ error: 'Authentication required to inspect pairing requests.' });
        return;
      }
      const idToken = authHeader.slice(7).trim();
      let decoded: { uid: string };
      try {
        decoded = await this.verifyFirebaseToken(idToken);
      } catch {
        res.status(401).json({ error: 'Invalid or expired mobile authentication session.' });
        return;
      }

      const pid = typeof req.query.pid === 'string' ? req.query.pid : '';
      const ch = typeof req.query.ch === 'string' ? req.query.ch : '';
      const pairing = this.pairings.get(pid);
      if (!pairing) {
        res.status(404).json({ error: 'Pairing request not found.' });
        return;
      }
      if (Date.now() > pairing.expiresAt) {
        pairing.status = 'expired';
        res.status(410).json({ error: 'This QR code has expired. Refresh it on the PC.' });
        return;
      }
      if (pairing.consumed || pairing.status === 'approved' || pairing.status === 'rejected') {
        res.status(409).json({ error: 'This QR code has already been used.' });
        return;
      }
      if (!safeCompare(pairing.challenge, ch)) {
        res.status(403).json({ error: 'QR pairing challenge verification failed.' });
        return;
      }
      if (pairing.status === 'scanned' && pairing.scannedByUid && pairing.scannedByUid !== decoded.uid) {
        res.status(409).json({ error: 'Another device is already reviewing this pairing request.' });
        return;
      }

      pairing.status = 'scanned';
      pairing.scannedByUid = decoded.uid;

      this.options.onPairingStatusPush?.(pid, { type: 'pairing:scanned', pairingId: pid });

      res.json({
        pairingId: pairing.pairingId,
        deviceName: pairing.deviceName,
        deviceType: pairing.deviceType,
        browser: pairing.browser,
        approxLocation: pairing.approxLocation,
        pcFingerprint: pairing.pcFingerprint,
        pcEcdhPub: pairing.pcEcdhPub,
        pcSignPub: pairing.pcSignPub,
        pcDeviceId: pairing.pcDeviceId,
        expiresAt: pairing.expiresAt,
      });
    });

    // 3. Mobile explicitly approves pairing & transfers E2EE wrapped key material (atomic)
    router.post('/pairing/approve', async (req: Request, res: Response) => {
      const ip = this.getClientIp(req);
      if (!this.checkRateLimit(`approve:${ip}`, 15, 60_000)) {
        res.status(429).json({ error: 'Too many approval attempts.' });
        return;
      }

      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith('Bearer ')) {
        res.status(401).json({ error: 'Authenticated mobile session required.' });
        return;
      }
      const idToken = authHeader.slice(7).trim();
      let decoded: { uid: string };
      try {
        decoded = await this.verifyFirebaseToken(idToken);
      } catch {
        res.status(401).json({ error: 'Invalid mobile Firebase ID token.' });
        return;
      }

      const body = (req.body || {}) as {
        pairingId?: string;
        challenge?: string;
        wrappedKeyBundle?: string;
        encryptedSnapshot?: string;
        mobileEcdhPub?: string;
        mobileSignPub?: string;
        mobileProfile?: Record<string, unknown>;
      };

      const pid = typeof body.pairingId === 'string' ? body.pairingId : '';
      const ch = typeof body.challenge === 'string' ? body.challenge : '';
      const pairing = this.pairings.get(pid);
      if (!pairing) {
        res.status(404).json({ error: 'Pairing request not found.' });
        return;
      }

      // Atomic concurrency & replay guard (single-threaded JS check before commit)
      if (pairing.processing) {
        res.status(409).json({ error: 'Simultaneous pairing approval already in progress.' });
        return;
      }
      pairing.processing = true;

      try {
        if (Date.now() > pairing.expiresAt) {
          pairing.status = 'expired';
          res.status(410).json({ error: 'QR code expired before approval.' });
          return;
        }
        if (pairing.consumed || pairing.status === 'approved' || pairing.status === 'rejected') {
          res.status(409).json({ error: 'Pairing request has already been consumed.' });
          return;
        }
        if (!safeCompare(pairing.challenge, ch)) {
          res.status(403).json({ error: 'Invalid pairing challenge.' });
          return;
        }
        if (pairing.status !== 'scanned' || pairing.scannedByUid !== decoded.uid) {
          res.status(403).json({ error: 'Scan this QR code from the authenticated account before approving it.' });
          return;
        }
        if (
          typeof body.wrappedKeyBundle !== 'string' ||
          body.wrappedKeyBundle.length < 16 ||
          typeof body.mobileEcdhPub !== 'string' ||
          typeof body.mobileSignPub !== 'string'
        ) {
          res.status(400).json({ error: 'Encrypted key wrapping bundle is required.' });
          return;
        }

        const now = Date.now();
        // Clear any prior revocation flag only if this is a brand-new deviceId
        if (this.revokedDeviceIds.has(`${decoded.uid}:${pairing.pcDeviceId}`)) {
          res.status(403).json({ error: 'This device ID was previously revoked. Refresh PC page to generate a new device identity.' });
          return;
        }

        pairing.status = 'approved';
        pairing.consumed = true;
        pairing.approvedByUid = decoded.uid;
        pairing.wrappedKeyBundle = body.wrappedKeyBundle;
        pairing.encryptedSnapshot = typeof body.encryptedSnapshot === 'string' ? body.encryptedSnapshot : '';
        pairing.mobileEcdhPub = body.mobileEcdhPub;
        pairing.mobileSignPub = body.mobileSignPub;
        pairing.mobileProfile = body.mobileProfile;

        const sessionId = crypto.randomUUID();
        const sessionExpiresAt = now + this.sessionTtlMs;
        const session: LinkedSessionRecord = {
          sessionId,
          uid: decoded.uid,
          deviceId: pairing.pcDeviceId,
          issuedAt: now,
          expiresAt: sessionExpiresAt,
          lastActiveAt: now,
          revoked: false,
        };
        this.linkedSessions.set(sessionId, session);
        pairing.issuedPcToken = this.mintPcSessionToken(session);
        pairing.issuedSessionExpiresAt = sessionExpiresAt;

        const deviceRecord: LinkedDeviceRecord = {
          deviceId: pairing.pcDeviceId,
          ownerId: decoded.uid,
          deviceName: pairing.deviceName,
          deviceType: pairing.deviceType,
          browser: pairing.browser,
          approxLocation: pairing.approxLocation,
          deviceEcdhPub: pairing.pcEcdhPub,
          deviceSignPub: pairing.pcSignPub,
          deviceFingerprint: pairing.pcFingerprint,
          status: 'active',
          isPrimary: false,
          linkedAt: now,
          lastActiveAt: now,
        };
        this.getOrCreateUserDevices(decoded.uid).set(pairing.pcDeviceId, deviceRecord);

        this.options.onPairingStatusPush?.(pid, { type: 'pairing:approved', pairingId: pid });

        res.json({ ok: true, device: deviceRecord });
      } finally {
        pairing.processing = false;
      }
    });

    // 4. Mobile explicitly rejects pairing
    router.post('/pairing/reject', async (req: Request, res: Response) => {
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith('Bearer ')) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      let decoded: { uid: string };
      try {
        decoded = await this.verifyFirebaseToken(authHeader.slice(7).trim());
      } catch {
        res.status(401).json({ error: 'Invalid mobile session.' });
        return;
      }

      const body = (req.body || {}) as { pairingId?: string; challenge?: string };
      const pid = typeof body.pairingId === 'string' ? body.pairingId : '';
      const ch = typeof body.challenge === 'string' ? body.challenge : '';
      const pairing = this.pairings.get(pid);
      if (!pairing) {
        res.status(404).json({ error: 'Pairing request not found.' });
        return;
      }
      if (!safeCompare(pairing.challenge, ch)) {
        res.status(403).json({ error: 'Invalid pairing challenge.' });
        return;
      }
      if (Date.now() > pairing.expiresAt) {
        pairing.status = 'expired';
        res.status(410).json({ error: 'Pairing request expired.' });
        return;
      }
      if (pairing.status !== 'scanned' || pairing.scannedByUid !== decoded.uid) {
        res.status(403).json({ error: 'Only the account that scanned this QR code can reject it.' });
        return;
      }
      if (pairing.consumed) {
        res.status(409).json({ error: 'Pairing already finalized.' });
        return;
      }
      pairing.status = 'rejected';
      pairing.consumed = true;
      this.options.onPairingStatusPush?.(pid, { type: 'pairing:rejected', pairingId: pid });
      res.json({ ok: true });
    });

    // 5. Originating PC polls for pairing completion (strictly bound to browserBindToken)
    router.get('/pairing/poll', (req: Request, res: Response) => {
      const ip = this.getClientIp(req);
      if (!this.checkRateLimit(`poll:${ip}`, 90, 60_000)) {
        res.status(429).json({ error: 'Too many poll requests.' });
        return;
      }

      const pid = typeof req.query.pid === 'string' ? req.query.pid : '';
      const bindToken =
        typeof req.headers['x-paksap-bind'] === 'string' ? req.headers['x-paksap-bind'] : '';
      const pairing = this.pairings.get(pid);
      if (!pairing) {
        res.status(404).json({ error: 'Pairing request not found.' });
        return;
      }
      if (!safeCompare(pairing.browserBindToken, bindToken)) {
        res.status(403).json({ error: 'Originating browser session verification failed.' });
        return;
      }

      if (pairing.status === 'rejected') {
        res.json({ status: 'rejected' });
        return;
      }

      if (Date.now() > pairing.expiresAt && pairing.status !== 'approved') {
        pairing.status = 'expired';
        res.json({ status: 'expired' });
        return;
      }

      if (pairing.status === 'approved') {
        if (pairing.sessionClaimed) {
          res.status(409).json({ error: 'Pairing session already claimed.' });
          return;
        }
        pairing.sessionClaimed = true;
        const responsePayload = {
          status: 'approved',
          pcSessionToken: pairing.issuedPcToken,
          sessionExpiresAt: pairing.issuedSessionExpiresAt,
          uid: pairing.approvedByUid,
          deviceId: pairing.pcDeviceId,
          wrappedKeyBundle: pairing.wrappedKeyBundle,
          encryptedSnapshot: pairing.encryptedSnapshot,
          mobileEcdhPub: pairing.mobileEcdhPub,
          mobileSignPub: pairing.mobileSignPub,
          mobileProfile: pairing.mobileProfile,
        };
        // Scrub single-use secrets immediately after claim
        delete pairing.issuedPcToken;
        delete pairing.wrappedKeyBundle;
        delete pairing.encryptedSnapshot;
        res.json(responsePayload);
        return;
      }

      res.json({ status: pairing.status, expiresAt: pairing.expiresAt });
    });

    // 6. Register Primary Mobile Device in server device registry
    router.post('/devices/register-primary', async (req: Request, res: Response) => {
      const authCtx = await this.authenticateBearer(req.headers.authorization);
      if (!authCtx || authCtx.authType !== 'firebase') {
        res.status(401).json({ error: 'Firebase authentication required.' });
        return;
      }

      const body = (req.body || {}) as {
        deviceId?: string;
        deviceName?: string;
        deviceType?: 'mobile' | 'desktop' | 'tablet' | 'web';
        browser?: string;
        deviceEcdhPub?: string;
        deviceSignPub?: string;
        deviceFingerprint?: string;
      };
      if (!body.deviceId || !ID_REGEX.test(body.deviceId)) {
        res.status(400).json({ error: 'Invalid deviceId.' });
        return;
      }

      const now = Date.now();
      const map = this.getOrCreateUserDevices(authCtx.uid);
      const existing = map.get(body.deviceId);
      const record: LinkedDeviceRecord = {
        deviceId: body.deviceId,
        ownerId: authCtx.uid,
        deviceName: (body.deviceName || 'Primary Device').slice(0, 64),
        deviceType: body.deviceType === 'desktop' ? 'desktop' : 'mobile',
        browser: (body.browser || 'Browser').slice(0, 64),
        approxLocation: this.inferApproxLocation(req),
        deviceEcdhPub: (body.deviceEcdhPub || '').slice(0, 512),
        deviceSignPub: (body.deviceSignPub || '').slice(0, 512),
        deviceFingerprint: (body.deviceFingerprint || '').slice(0, 128),
        status: 'active',
        isPrimary: true,
        linkedAt: existing?.linkedAt ?? now,
        lastActiveAt: now,
      };
      map.set(body.deviceId, record);
      res.json({ ok: true, device: record });
    });

    // 7. List Linked Devices for Authenticated Account
    router.get('/devices', async (req: Request, res: Response) => {
      const authCtx = await this.authenticateBearer(req.headers.authorization);
      if (!authCtx) {
        res.status(401).json({ error: 'Authentication required to view linked devices.' });
        return;
      }
      const currentDid =
        authCtx.deviceId ||
        (typeof req.headers['x-paksap-device-id'] === 'string'
          ? req.headers['x-paksap-device-id']
          : undefined);
      res.json({ devices: this.listUserDevices(authCtx.uid, currentDid) });
    });

    // 8. Revoke / Remove a Linked Device
    router.post('/devices/revoke', async (req: Request, res: Response) => {
      const authCtx = await this.authenticateBearer(req.headers.authorization);
      if (!authCtx) {
        res.status(401).json({ error: 'Authentication required to revoke a device.' });
        return;
      }
      const body = (req.body || {}) as { deviceId?: string };
      const targetDeviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
      if (!targetDeviceId || !ID_REGEX.test(targetDeviceId)) {
        res.status(400).json({ error: 'Invalid target deviceId.' });
        return;
      }
      const dev = this.devicesByUser.get(authCtx.uid)?.get(targetDeviceId);
      if (dev?.isPrimary) {
        res.status(400).json({ error: 'Primary mobile device cannot be removed here; sign out instead.' });
        return;
      }
      const ok = this.revokeDevice(authCtx.uid, targetDeviceId);
      res.json({ ok, revokedDeviceId: targetDeviceId });
    });

    // 9. Linked PC explicit logout (revokes its own session immediately)
    router.post('/devices/logout', async (req: Request, res: Response) => {
      const authCtx = await this.authenticateBearer(req.headers.authorization);
      if (!authCtx) {
        res.status(401).json({ error: 'Not authenticated.' });
        return;
      }
      if (authCtx.authType === 'linked_pc' && authCtx.deviceId) {
        this.revokeDevice(authCtx.uid, authCtx.deviceId);
      }
      res.json({ ok: true });
    });

    // 10. Validate current linked PC session (returns session TTL & device info)
    router.get('/linked/session', async (req: Request, res: Response) => {
      const authCtx = await this.authenticateBearer(req.headers.authorization);
      if (!authCtx || authCtx.authType !== 'linked_pc' || !authCtx.sessionId) {
        res.status(401).json({ error: 'PC session expired or revoked.' });
        return;
      }
      const session = this.linkedSessions.get(authCtx.sessionId);
      if (!session || session.revoked) {
        res.status(401).json({ error: 'PC session revoked.' });
        return;
      }
      res.json({
        valid: true,
        uid: session.uid,
        deviceId: session.deviceId,
        expiresAt: session.expiresAt,
      });
    });

    // 11. Mobile pushes an E2EE encrypted delta/snapshot update to an active linked PC
    router.post('/linked/sync-snapshot', async (req: Request, res: Response) => {
      const authCtx = await this.authenticateBearer(req.headers.authorization);
      if (!authCtx || authCtx.authType !== 'firebase') {
        res.status(401).json({ error: 'Primary mobile authentication required.' });
        return;
      }
      const body = (req.body || {}) as { targetDeviceId?: string; encryptedSnapshot?: string };
      if (!body.targetDeviceId || typeof body.encryptedSnapshot !== 'string') {
        res.status(400).json({ error: 'Invalid sync payload.' });
        return;
      }
      this.options.onSnapshotUpdatedPush?.(authCtx.uid, body.targetDeviceId, body.encryptedSnapshot);
      res.json({ ok: true });
    });

    return router;
  }
}

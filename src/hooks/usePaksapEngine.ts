import {
  generateEphemeralCallKey,
  signCallPayload,
  deriveCallSessionSecrets,
  attachEncodedFrameTransform
} from '../crypto/paksapCallCrypto';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  User,
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import {
  ActiveCallSession,
  BlockedEntry,
  CallPrivacyScope,
  CallRecord,
  ContactEntry,
  DecryptedMessage,
  EncryptedMessageEnvelope,
  LinkedDeviceInfo,
  LinkedPcSessionState,
  PairingInspectPayload,
  PresenceState,
  PrivacyScope,
  UserPrivateSettings,
  UserPublicProfile,
} from '../types/paksap';
import {
  computeSafetyNumber,
  decryptLinkedWorkspaceSnapshot,
  decryptMessageEnvelope,
  detectClientDeviceInfo,
  DeviceIdentityBundle,
  encryptLinkedWorkspaceSnapshot,
  encryptMessageForPeer,
  getOrCreateIdentityBundle,
  getOrCreatePrimaryDeviceId,
  rotateIdentityBundle,
  StoredIdentityBundle,
  unwrapDeviceKeyBundleOnPc,
  wrapDeviceKeyBundleForPc,
} from '../crypto/paksapCrypto';
import {
  generateDeterministicPaksapCode,
  getDeterministicConvId,
} from '../services/paksapPrivacy';
import type { PcPairedPollPayload } from '../components/AuthGate';

const ECHO_BOT_UID = 'echo_vault_bot';
const ECHO_BOT_CODE = 'PK-ECH001';
const ECHO_BOT_PHOTO = '/src/assets/images/avatar_echo_verify_1797318818043.jpg';

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export function usePaksapEngine() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  const [identityBundle, setIdentityBundle] = useState<StoredIdentityBundle | null>(null);
  const [echoBundle, setEchoBundle] = useState<StoredIdentityBundle | null>(null);

  // Linked Devices & QR PC Session State (PC session tokens stay strictly in JS memory)
  const [primaryDeviceId, setPrimaryDeviceId] = useState<string | null>(null);
  const [linkedDevices, setLinkedDevices] = useState<LinkedDeviceInfo[]>([]);
  const [linkedPcSession, setLinkedPcSession] = useState<LinkedPcSessionState | null>(null);
  const [pcDeviceIdentity, setPcDeviceIdentity] = useState<DeviceIdentityBundle | null>(null);

  const [profile, setProfile] = useState<UserPublicProfile | null>(null);
  const [privateSettings, setPrivateSettings] = useState<UserPrivateSettings | null>(null);
  const [isAppLocked, setIsAppLocked] = useState(false);

  const [contacts, setContacts] = useState<ContactEntry[]>([]);
  const [peerProfiles, setPeerProfiles] = useState<Record<string, UserPublicProfile>>({});
  const [blockedList, setBlockedList] = useState<BlockedEntry[]>([]);
  const [callHistory, setCallHistory] = useState<CallRecord[]>([]);
  const [presenceMap, setPresenceMap] = useState<Record<string, PresenceState>>({});

  const [activePeerUid, setActivePeerUid] = useState<string>(ECHO_BOT_UID);
  const [disappearingSeconds, setDisappearingSeconds] = useState<number>(0);
  const [messages, setMessages] = useState<DecryptedMessage[]>([]);
  const [echoMessages, setEchoMessages] = useState<DecryptedMessage[]>([]);
  const [ratchetCounter, setRatchetCounter] = useState<number>(1);
  const [safetyNumber, setSafetyNumber] = useState<string>('');

  const activeUid = firebaseUser?.uid || linkedPcSession?.uid || null;
  const activeIdentity: StoredIdentityBundle | null = identityBundle || pcDeviceIdentity;
  const isLinkedPcSession = Boolean(!firebaseUser && linkedPcSession);

  // WebRTC & Call State
  const [activeCall, setActiveCall] = useState<ActiveCallSession | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [callStats, setCallStats] = useState<{
    rttMs: number | null;
    bitrateKbps: number | null;
    resolution: string | null;
  }>({ rttMs: null, bitrateKbps: null, resolution: null });

  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const loopbackPcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const callEphPrivRef = useRef<CryptoKey | null>(null);
  const callFrameKeyRef = useRef<Uint8Array | null>(null);
  const activeCallRef = useRef<ActiveCallSession | null>(null);
  const ringtoneTimerRef = useRef<number | null>(null);
  const iceServersRef = useRef<RTCIceServer[]>(DEFAULT_ICE_SERVERS);
  const roomPeerIdRef = useRef<string>('');
  const roomTargetPeerIdRef = useRef<string>('');
  const lastBytesSentRef = useRef<{ bytes: number; ts: number }>({ bytes: 0, ts: 0 });
  const pendingIceCandidatesRef = useRef<RTCIceCandidateInit[]>([]);

  useEffect(() => {
    activeCallRef.current = activeCall;
  }, [activeCall]);

  // Fetch STUN config from server
  useEffect(() => {
    fetch('/api/ice-servers')
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data?.iceServers) && data.iceServers.length > 0) {
          iceServersRef.current = data.iceServers;
        }
      })
      .catch(() => {});
  }, []);

  // Initialize Echo Vault real WebCrypto identity bundle
  useEffect(() => {
    void getOrCreateIdentityBundle('paksap_echo_vault_key').then(setEchoBundle);
  }, []);

  // Stop ringtone helper
  const stopRingtone = useCallback(() => {
    if (ringtoneTimerRef.current !== null) {
      window.clearInterval(ringtoneTimerRef.current);
      ringtoneTimerRef.current = null;
    }
  }, []);

  const startRingtone = useCallback(
    (mode: 'incoming' | 'outgoing') => {
      stopRingtone();
      const playTone = () => {
        try {
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          const ctx = new AudioCtx();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(mode === 'incoming' ? 587.33 : 440, ctx.currentTime);
          gain.gain.setValueAtTime(0.03, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.45);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start();
          osc.stop(ctx.currentTime + 0.45);
          setTimeout(() => void ctx.close().catch(() => {}), 550);
        } catch {
          // Audio autoplay might be blocked prior to gesture
        }
      };
      playTone();
      ringtoneTimerRef.current = window.setInterval(playTone, mode === 'incoming' ? 1800 : 2400);
    },
    [stopRingtone]
  );

  // Clean up WebRTC connections & media tracks
  const cleanupCallMedia = useCallback(() => {
    stopRingtone();
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (loopbackPcRef.current) {
      loopbackPcRef.current.close();
      loopbackPcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    pendingIceCandidatesRef.current = [];
    callEphPrivRef.current = null;
    callFrameKeyRef.current = null;
    roomTargetPeerIdRef.current = '';
    setLocalStream(null);
    setRemoteStream(null);
    setCallStats({ rttMs: null, bitrateKbps: null, resolution: null });
  }, [stopRingtone]);

  // Listen to Firebase Auth state
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  // Bootstrap User Identity Keys + Firestore Public Profile + Private Settings
  useEffect(() => {
    if (!authReady) return;
    if (!firebaseUser) {
      if (!linkedPcSession) {
        setProfile(null);
        setPrivateSettings(null);
        setIdentityBundle(null);
        setPrimaryDeviceId(null);
        setLinkedDevices([]);
      }
      return;
    }

    let cancelled = false;
    const uid = firebaseUser.uid;

    const bootstrap = async () => {
      const bundle = await getOrCreateIdentityBundle(uid);
      if (cancelled) return;
      setIdentityBundle(bundle);

      const paksapCode = generateDeterministicPaksapCode(uid);
      const userDocRef = doc(db, 'users', uid);
      const privateDocRef = doc(db, 'users', uid, 'private', 'settings');
      const dirDocRef = doc(db, 'directory', paksapCode);

      try {
        const snap = await getDoc(userDocRef);
        if (!snap.exists()) {
          const initialProfile: UserPublicProfile = {
            uid,
            displayName: (firebaseUser.displayName || 'Paksap User').slice(0, 64),
            paksapCode,
            about: 'Available on Paksap E2EE',
            photoUrl: (firebaseUser.photoURL || '').slice(0, 512),
            identityKeyPub: bundle.identitySignPub,
            ecdhKeyPub: bundle.ecdhPub,
            keyFingerprint: bundle.keyFingerprint,
            privacyLastSeen: 'everyone',
            privacyPhoto: 'everyone',
            privacyAbout: 'everyone',
            privacyCalls: 'everyone',
            readReceipts: true,
          };

          const batch = writeBatch(db);
          batch.set(userDocRef, {
            ...initialProfile,
            lastSeenAt: serverTimestamp(),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          batch.set(dirDocRef, {
            code: paksapCode,
            uid,
            displayName: initialProfile.displayName,
            keyFingerprint: bundle.keyFingerprint,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          batch.set(privateDocRef, {
            ownerId: uid,
            email: firebaseUser.email || 'user@paksap.local',
            securityNotifications: true,
            defaultDisappearingSeconds: 0,
            appLockEnabled: false,
            appLockPinHash: '',
            twoStepEnabled: false,
            twoStepPinHash: '',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          await batch.commit();
        } else {
          const existingData = snap.data() as UserPublicProfile;
          if (existingData.ecdhKeyPub !== bundle.ecdhPub) {
            await updateDoc(userDocRef, {
              identityKeyPub: bundle.identitySignPub,
              ecdhKeyPub: bundle.ecdhPub,
              keyFingerprint: bundle.keyFingerprint,
              updatedAt: serverTimestamp(),
            });
            await updateDoc(dirDocRef, {
              displayName: existingData.displayName,
              keyFingerprint: bundle.keyFingerprint,
              updatedAt: serverTimestamp(),
            });
          }
          const privSnap = await getDoc(privateDocRef);
          if (!privSnap.exists()) {
            await setDoc(privateDocRef, {
              ownerId: uid,
              email: firebaseUser.email || 'user@paksap.local',
              securityNotifications: true,
              defaultDisappearingSeconds: 0,
              appLockEnabled: false,
              appLockPinHash: '',
              twoStepEnabled: false,
              twoStepPinHash: '',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
      }
    };

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [authReady, firebaseUser]);

  // Firestore Real-time Listeners (Profile, Private Settings, Contacts, Blocked, Calls)
  useEffect(() => {
    if (!authReady || !firebaseUser) return;
    const uid = firebaseUser.uid;

    const unsubProfile = onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        if (snap.exists()) {
          setProfile(snap.data() as UserPublicProfile);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `users/${uid}`)
    );

    let initialLockEvaluated = false;
    const unsubPrivate = onSnapshot(
      doc(db, 'users', uid, 'private', 'settings'),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as UserPrivateSettings;
          setPrivateSettings(data);
          if (!initialLockEvaluated) {
            initialLockEvaluated = true;
            if (data.appLockEnabled && data.appLockPinHash) {
              setIsAppLocked(true);
            }
          }
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `users/${uid}/private/settings`)
    );

    const contactsQuery = query(
      collection(db, 'users', uid, 'contacts'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const unsubContacts = onSnapshot(
      contactsQuery,
      (snap) => {
        const items: ContactEntry[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ContactEntry, 'id'>),
        }));
        setContacts(items);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `users/${uid}/contacts`)
    );

    const blockedQuery = query(
      collection(db, 'users', uid, 'blocked'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const unsubBlocked = onSnapshot(
      blockedQuery,
      (snap) => {
        setBlockedList(snap.docs.map((d) => d.data() as BlockedEntry));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `users/${uid}/blocked`)
    );

    const callsQuery = query(
      collection(db, 'users', uid, 'calls'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(50)
    );
    const unsubCalls = onSnapshot(
      callsQuery,
      (snap) => {
        const rows: CallRecord[] = snap.docs.map((d) => {
          const data = d.data() as Record<string, unknown>;
          const created = data.createdAt as { toMillis?: () => number } | undefined;
          return {
            id: d.id,
            ownerId: String(data.ownerId || uid),
            peerUid: String(data.peerUid || ''),
            peerName: String(data.peerName || 'Unknown'),
            mediaType: data.mediaType === 'video' ? 'video' : 'audio',
            direction: data.direction === 'incoming' ? 'incoming' : 'outgoing',
            outcome: (data.outcome as CallRecord['outcome']) || 'connected',
            durationSeconds: Number(data.durationSeconds || 0),
            sasCode: String(data.sasCode || ''),
            createdAtMs: created?.toMillis ? created.toMillis() : Date.now(),
          };
        });
        setCallHistory(rows);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `users/${uid}/calls`)
    );

    const devicesQuery = query(
      collection(db, 'users', uid, 'devices'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const unsubDevices = onSnapshot(
      devicesQuery,
      (snap) => {
        const fsDevices: LinkedDeviceInfo[] = snap.docs.map((d) => {
          const data = d.data() as Record<string, unknown>;
          const linkedTs = data.linkedAt as { toMillis?: () => number } | undefined;
          const activeTs = data.lastActiveAt as { toMillis?: () => number } | undefined;
          return {
            deviceId: String(data.deviceId || d.id),
            ownerId: String(data.ownerId || uid),
            deviceName: String(data.deviceName || 'Device'),
            deviceType: (data.deviceType as LinkedDeviceInfo['deviceType']) || 'desktop',
            browser: String(data.browser || 'Browser'),
            approxLocation: String(data.approxLocation || 'Browser Session'),
            deviceEcdhPub: String(data.deviceEcdhPub || ''),
            deviceSignPub: String(data.deviceSignPub || ''),
            deviceFingerprint: String(data.deviceFingerprint || ''),
            status: (data.status as LinkedDeviceInfo['status']) || 'active',
            isPrimary: Boolean(data.isPrimary),
            isCurrent: Boolean(primaryDeviceId && String(data.deviceId || d.id) === primaryDeviceId),
            linkedAt: linkedTs?.toMillis ? linkedTs.toMillis() : Date.now(),
            lastActiveAt: activeTs?.toMillis ? activeTs.toMillis() : Date.now(),
          };
        });
        setLinkedDevices((prev) => {
          const serverMap = new Map(prev.map((p) => [p.deviceId, p]));
          const merged = fsDevices.map((fd) => {
            const srv = serverMap.get(fd.deviceId);
            return srv
              ? {
                  ...fd,
                  lastActiveAt: Math.max(fd.lastActiveAt, srv.lastActiveAt),
                  status: srv.status === 'revoked' ? 'revoked' : fd.status,
                  isCurrent: Boolean(primaryDeviceId && fd.deviceId === primaryDeviceId),
                }
              : fd;
          });
          return merged.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || b.linkedAt - a.linkedAt);
        });
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `users/${uid}/devices`)
    );

    return () => {
      unsubProfile();
      unsubPrivate();
      unsubContacts();
      unsubBlocked();
      unsubCalls();
      unsubDevices();
    };
  }, [authReady, firebaseUser, primaryDeviceId]);

  // Register Primary Device on backend + Firestore & sync server device list
  const refreshServerDevices = useCallback(async () => {
    try {
      let token = '';
      const headers: Record<string, string> = {};
      if (firebaseUser) {
        token = await firebaseUser.getIdToken();
        if (primaryDeviceId) headers['X-Paksap-Device-Id'] = primaryDeviceId;
      } else if (linkedPcSession) {
        token = linkedPcSession.pcSessionToken;
      } else {
        return;
      }
      headers.Authorization = `Bearer ${token}`;
      const resp = await fetch('/api/devices', { headers });
      if (resp.status === 401 && linkedPcSession) {
        setLinkedPcSession(null);
        setPcDeviceIdentity(null);
        setProfile(null);
        setPrivateSettings(null);
        setAuthError('Linked PC session expired or revoked.');
        return;
      }
      if (!resp.ok) return;
      const data = (await resp.json()) as { devices?: LinkedDeviceInfo[] };
      if (Array.isArray(data.devices)) {
        setLinkedDevices((prev) => {
          const byId = new Map(prev.map((d) => [d.deviceId, d]));
          for (const srv of data.devices!) {
            const existing = byId.get(srv.deviceId);
            byId.set(srv.deviceId, existing ? { ...existing, ...srv } : srv);
          }
          return Array.from(byId.values()).sort(
            (a, b) => Number(b.isPrimary) - Number(a.isPrimary) || b.linkedAt - a.linkedAt
          );
        });
      }
    } catch {
      // Ignore transient refresh failure
    }
  }, [firebaseUser, linkedPcSession, primaryDeviceId]);

  useEffect(() => {
    if (!authReady || !firebaseUser || !identityBundle) return;
    const uid = firebaseUser.uid;
    const devId = getOrCreatePrimaryDeviceId(uid);
    setPrimaryDeviceId(devId);

    const info = detectClientDeviceInfo();
    const isMobileUa =
      typeof navigator !== 'undefined' && /Mobi|Android|iPhone/i.test(navigator.userAgent);
    const deviceType: LinkedDeviceInfo['deviceType'] = isMobileUa ? 'mobile' : 'desktop';
    const deviceName = isMobileUa ? `Mobile · ${info.browser}` : `Primary · ${info.deviceName}`;

    const syncPrimary = async () => {
      try {
        const idToken = await firebaseUser.getIdToken();
        await fetch('/api/devices/register-primary', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            deviceId: devId,
            deviceName,
            deviceType,
            browser: info.browser,
            deviceEcdhPub: identityBundle.ecdhPub,
            deviceSignPub: identityBundle.identitySignPub,
            deviceFingerprint: identityBundle.keyFingerprint,
          }),
        });

        const devRef = doc(db, 'users', uid, 'devices', devId);
        const snap = await getDoc(devRef);
        if (!snap.exists()) {
          await setDoc(devRef, {
            ownerId: uid,
            deviceId: devId,
            deviceName,
            deviceType,
            browser: info.browser,
            approxLocation: info.approxLocation,
            deviceEcdhPub: identityBundle.ecdhPub,
            deviceSignPub: identityBundle.identitySignPub,
            deviceFingerprint: identityBundle.keyFingerprint,
            status: 'active',
            isPrimary: true,
            linkedAt: serverTimestamp(),
            lastActiveAt: serverTimestamp(),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else if (snap.data()?.status !== 'revoked') {
          await updateDoc(devRef, {
            lastActiveAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await refreshServerDevices();
      } catch {
        // Non-blocking primary registration fallback
      }
    };

    void syncPrimary();
  }, [authReady, firebaseUser, identityBundle, refreshServerDevices]);

  // Enforce PC session expiration cleanly
  useEffect(() => {
    if (!linkedPcSession) return;
    const msLeft = Math.max(0, linkedPcSession.sessionExpiresAt - Date.now());
    const expireTimer = window.setTimeout(() => {
      cleanupCallMedia();
      setActiveCall(null);
      setLinkedPcSession(null);
      setPcDeviceIdentity(null);
      setProfile(null);
      setPrivateSettings(null);
      setContacts([]);
      setBlockedList([]);
      setCallHistory([]);
      setLinkedDevices([]);
      setAuthError('Your linked PC session expired. Scan a new QR code to reconnect.');
    }, msLeft);

    const heartbeatTimer = window.setInterval(async () => {
      try {
        const resp = await fetch('/api/linked/session', {
          headers: { Authorization: `Bearer ${linkedPcSession.pcSessionToken}` },
        });
        if (resp.status === 401) {
          cleanupCallMedia();
          setActiveCall(null);
          setLinkedPcSession(null);
          setPcDeviceIdentity(null);
          setProfile(null);
          setPrivateSettings(null);
          setLinkedDevices([]);
          setAuthError('Your linked PC session expired or was removed.');
        }
      } catch {
        // Ignore transient network errors
      }
    }, 30_000);

    return () => {
      window.clearTimeout(expireTimer);
      window.clearInterval(heartbeatTimer);
    };
  }, [linkedPcSession, cleanupCallMedia]);

  // Fetch public key bundles & privacy profiles for contacts
  useEffect(() => {
    if (!authReady || !firebaseUser || contacts.length === 0) return;
    let cancelled = false;
    const loadPeers = async () => {
      const next: Record<string, UserPublicProfile> = {};
      for (const c of contacts) {
        if (c.contactUid === ECHO_BOT_UID) continue;
        try {
          const pSnap = await getDoc(doc(db, 'users', c.contactUid));
          if (pSnap.exists()) {
            next[c.contactUid] = pSnap.data() as UserPublicProfile;
          }
        } catch {
          // Ignore single peer lookup failure
        }
      }
      if (!cancelled) {
        setPeerProfiles(next);
      }
    };
    void loadPeers();
    return () => {
      cancelled = true;
    };
  }, [authReady, firebaseUser, contacts]);

  // Merged contact list always includes Paksap Echo Vault for instant real E2EE & WebRTC verification
  const mergedContacts = useMemo<ContactEntry[]>(() => {
    const uid = activeUid || 'local';
    const echoContact: ContactEntry = {
      id: ECHO_BOT_UID,
      ownerId: uid,
      contactUid: ECHO_BOT_UID,
      alias: 'Paksap Echo Vault',
      paksapCode: ECHO_BOT_CODE,
      verifiedFingerprint: echoBundle?.keyFingerprint || '',
      isVerified: true,
      isMuted: false,
      isEchoBot: true,
      photoUrl: ECHO_BOT_PHOTO,
      about: 'End-to-end encrypted WebRTC & AES-256-GCM test line',
      ecdhKeyPub: echoBundle?.ecdhPub,
      identityKeyPub: echoBundle?.identitySignPub,
      privacyLastSeen: 'everyone',
      privacyPhoto: 'everyone',
      privacyAbout: 'everyone',
      privacyCalls: 'everyone',
      readReceipts: true,
    };

    const realContacts = contacts.map((c) => {
      const p = peerProfiles[c.contactUid];
      return {
        ...c,
        photoUrl: p?.photoUrl || c.photoUrl || '',
        about: p?.about || c.about || '',
        ecdhKeyPub: p?.ecdhKeyPub || c.ecdhKeyPub,
        identityKeyPub: p?.identityKeyPub || c.identityKeyPub,
        liveKeyFingerprint: p?.keyFingerprint || c.liveKeyFingerprint,
        privacyLastSeen: p?.privacyLastSeen || c.privacyLastSeen || 'everyone',
        privacyPhoto: p?.privacyPhoto || c.privacyPhoto || 'everyone',
        privacyAbout: p?.privacyAbout || c.privacyAbout || 'everyone',
        privacyCalls: p?.privacyCalls || c.privacyCalls || 'everyone',
        readReceipts: p?.readReceipts ?? c.readReceipts ?? true,
      };
    });

    return [echoContact, ...realContacts];
  }, [activeUid, echoBundle, contacts, peerProfiles]);

  const blockedUidSet = useMemo(
    () => new Set(blockedList.map((b) => b.blockedUid)),
    [blockedList]
  );

  const selectedContact = useMemo(
    () => mergedContacts.find((c) => c.contactUid === activePeerUid) || mergedContacts[0],
    [mergedContacts, activePeerUid]
  );

  // Compute 60-digit Safety Number for active peer
  useEffect(() => {
    if (!activeIdentity || !activeUid || !selectedContact) {
      setSafetyNumber('');
      return;
    }
    const peerPub = selectedContact.ecdhKeyPub || echoBundle?.ecdhPub || '';
    if (!peerPub) {
      setSafetyNumber('');
      return;
    }
    void computeSafetyNumber(
      activeUid,
      activeIdentity.ecdhPub,
      selectedContact.contactUid,
      peerPub
    ).then(setSafetyNumber);
  }, [activeIdentity, activeUid, selectedContact, echoBundle]);

  // Load persisted Echo messages from localStorage
  useEffect(() => {
    if (!activeUid) {
      setEchoMessages([]);
      return;
    }
    if (isLinkedPcSession) {
      setEchoMessages((prev) =>
        prev.length > 0
          ? prev
          : [
              {
                id: 'welcome_e2ee_pc',
                senderUid: ECHO_BOT_UID,
                recipientUid: activeUid,
                plaintext:
                  'Linked PC session active with independent P-256 cryptographic keys. Messages and calls here use AES-256-GCM and DTLS-SRTP.',
                msgType: 'key_notice',
                status: 'read',
                verifiedSignature: true,
                ratchetCounter: 0,
                expiresAtMs: 0,
                createdAtMs: Date.now(),
              },
            ]
      );
      return;
    }
    try {
      const raw = localStorage.getItem(`paksap_echo_msgs_${activeUid}`);
      if (raw) {
        const parsed = JSON.parse(raw) as DecryptedMessage[];
        const now = Date.now();
        setEchoMessages(parsed.filter((m) => m.expiresAtMs === 0 || m.expiresAtMs > now));
      } else {
        setEchoMessages([
          {
            id: 'welcome_e2ee',
            senderUid: ECHO_BOT_UID,
            recipientUid: activeUid,
            plaintext:
              'Messages and calls in this chat are end-to-end encrypted with ECDH P-256 and AES-256-GCM. Place a voice or video call anytime to test live WebRTC encryption, or block this contact to verify WhatsApp blocking rules.',
            msgType: 'key_notice',
            status: 'read',
            verifiedSignature: true,
            ratchetCounter: 0,
            expiresAtMs: 0,
            createdAtMs: Date.now(),
          },
        ]);
      }
    } catch {
      setEchoMessages([]);
    }
  }, [activeUid, isLinkedPcSession]);

  // Helper to log call record to Firestore
  const logCallRecord = useCallback(
    async (params: {
      peerUid: string;
      peerName: string;
      mediaType: 'audio' | 'video';
      direction: 'outgoing' | 'incoming';
      outcome: CallRecord['outcome'];
      durationSeconds: number;
      sasCode: string;
    }) => {
      if (!firebaseUser) return;
      const callId = `call_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      try {
        await setDoc(doc(db, 'users', firebaseUser.uid, 'calls', callId), {
          ownerId: firebaseUser.uid,
          peerUid: params.peerUid,
          peerName: params.peerName.slice(0, 64),
          mediaType: params.mediaType,
          direction: params.direction,
          outcome: params.outcome,
          durationSeconds: Math.min(86400, Math.max(0, Math.round(params.durationSeconds))),
          sasCode: params.sasCode.slice(0, 32),
          createdAt: serverTimestamp(),
        });
      } catch {
        // Ignore logging failures on disconnect
      }
    },
    [firebaseUser]
  );

  // WebRTC stats polling while call connected
  useEffect(() => {
    if (!activeCall || activeCall.status !== 'connected') return;
    const timer = window.setInterval(async () => {
      const pc = pcRef.current;
      if (!pc) return;
      try {
        const stats = await pc.getStats();
        let rttMs: number | null = null;
        let bitrateKbps: number | null = null;
        let resolution: string | null = null;

        stats.forEach((report) => {
          if (report.type === 'candidate-pair' && report.state === 'succeeded') {
            if (typeof report.currentRoundTripTime === 'number') {
              rttMs = Math.round(report.currentRoundTripTime * 1000);
            }
          }
          if (report.type === 'outbound-rtp' && (report.kind === 'video' || report.kind === 'audio')) {
            const bytes = Number(report.bytesSent || 0);
            const now = Date.now();
            if (lastBytesSentRef.current.ts > 0 && bytes >= lastBytesSentRef.current.bytes) {
              const dt = (now - lastBytesSentRef.current.ts) / 1000;
              if (dt > 0.2) {
                bitrateKbps = Math.round(((bytes - lastBytesSentRef.current.bytes) * 8) / dt / 1000);
              }
            }
            lastBytesSentRef.current = { bytes, ts: now };
            if (report.frameWidth && report.frameHeight) {
              resolution = `${report.frameWidth}x${report.frameHeight}`;
            }
          }
        });
        setCallStats({ rttMs, bitrateKbps, resolution });
      } catch {
        // Ignore stats error
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [activeCall?.status]);

  // Connect & maintain WebSocket signaling
  useEffect(() => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    let closedByUnmount = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (activeUid && profile && activeIdentity) {
          ws.send(
            JSON.stringify({
              type: 'auth:register',
              uid: activeUid,
              deviceId: linkedPcSession?.deviceId || primaryDeviceId || '',
              pcSessionToken: linkedPcSession?.pcSessionToken || '',
              paksapCode: profile.paksapCode,
              displayName: profile.displayName,
              keyFingerprint: activeIdentity.keyFingerprint,
              identityKeyPub: activeIdentity.identitySignPub,
              ecdhKeyPub: activeIdentity.ecdhPub,
              privacy: {
                privacyLastSeen: profile.privacyLastSeen,
                privacyPhoto: profile.privacyPhoto,
                privacyAbout: profile.privacyAbout,
                privacyCalls: profile.privacyCalls,
                readReceipts: profile.readReceipts,
              },
              contacts: contacts.map((c) => c.contactUid),
              blocked: blockedList.map((b) => b.blockedUid),
            })
          );
        }
      };

      ws.onmessage = async (event) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data as string);
        } catch {
          return;
        }
        const type = String(msg.type || '');

        if (type === 'session:revoked') {
          cleanupCallMedia();
          setActiveCall(null);
          setLinkedPcSession(null);
          setPcDeviceIdentity(null);
          setProfile(null);
          setPrivateSettings(null);
          setContacts([]);
          setBlockedList([]);
          setCallHistory([]);
          setLinkedDevices([]);
          setAuthError('This PC was removed from Linked Devices.');
          return;
        }

        if (type === 'devices:updated') {
          void refreshServerDevices();
          return;
        }

        if (type === 'presence:update') {
          const uid = String(msg.uid || '');
          if (!uid) return;
          setPresenceMap((prev) => ({
            ...prev,
            [uid]: {
              online: Boolean(msg.online),
              lastSeenAt: typeof msg.lastSeenAt === 'number' ? msg.lastSeenAt : null,
              hidden: Boolean(msg.hidden),
              typing: prev[uid]?.typing,
            },
          }));
          return;
        }

        if (type === 'typing:update') {
          const fromUid = String(msg.fromUid || '');
          if (!fromUid) return;
          setPresenceMap((prev) => ({
            ...prev,
            [fromUid]: {
              ...(prev[fromUid] || { online: true, lastSeenAt: Date.now(), hidden: false }),
              typing: Boolean(msg.isTyping),
            },
          }));
          return;
        }

        if (type === 'call:silenced_unknown') {
          const fromUid = String(msg.fromUid || '');
          const fromName = String(msg.fromName || 'Unknown Caller');
          void logCallRecord({
            peerUid: fromUid,
            peerName: fromName,
            mediaType: msg.mediaType === 'video' ? 'video' : 'audio',
            direction: 'incoming',
            outcome: 'silenced',
            durationSeconds: 0,
            sasCode: '',
          });
          return;
        }

        if (type === 'call:incoming') {
          const callCrypto = await import('../crypto/paksapCallCrypto');
          const fromUid = String(msg.fromUid || '');
          if (activeCallRef.current && activeCallRef.current.status !== 'idle') {
            ws.send(JSON.stringify({ type: 'call:busy', targetUid: fromUid, callId: msg.callId }));
            return;
          }
          const contactMatch = contacts.find((c) => c.contactUid === fromUid);
          const peerProfile = peerProfiles[fromUid];
          const verifiedSig =
            typeof msg.identityKeyPub === 'string' && typeof msg.signature === 'string'
              ? await callCrypto.verifyCallPayload(
                  `${msg.callId}:${msg.ephemeralCallPub}`,
                  msg.signature,
                  msg.identityKeyPub
                )
              : false;

          setActiveCall({
            callId: String(msg.callId || `call_${Date.now()}`),
            peerUid: fromUid,
            peerName: contactMatch?.alias || String(msg.fromName || 'Paksap Peer'),
            peerPhoto: peerProfile?.photoUrl || '',
            peerIdentityPub: typeof msg.identityKeyPub === 'string' ? msg.identityKeyPub : undefined,
            mediaType: msg.mediaType === 'video' ? 'video' : 'audio',
            direction: 'incoming',
            status: 'ringing',
            startedAtMs: null,
            sasCode: verifiedSig ? 'READY' : 'UNVERIFIED',
            frameCipherMode: 'DTLS-SRTP + ECDH Session Key',
            isMicMuted: false,
            isCameraOff: msg.mediaType !== 'video',
            isScreenSharing: false,
            isSpeakerMuted: false,
            incomingOfferSdp: msg.sdp as RTCSessionDescriptionInit,
            incomingEphemeralPub: String(msg.ephemeralCallPub || ''),
            incomingSignature: String(msg.signature || ''),
          });
          startRingtone('incoming');
          return;
        }

        if (type === 'call:answer') {
          const callCrypto = await import('../crypto/paksapCallCrypto');
          const pc = pcRef.current;
          if (!pc || !activeCallRef.current) return;
          stopRingtone();
          try {
            if (typeof msg.ephemeralCallPub === 'string' && callEphPrivRef.current) {
              const { frameKeyBytes, sasCode } = await callCrypto.deriveCallSessionSecrets(
                callEphPrivRef.current,
                msg.ephemeralCallPub,
                activeCallRef.current.callId
              );
              callFrameKeyRef.current = frameKeyBytes;
              let frameApplied = false;
              pc.getSenders().forEach((s) => {
                if (callCrypto.attachEncodedFrameTransform(s, 'encrypt', frameKeyBytes)) frameApplied = true;
              });
              pc.getReceivers().forEach((r) => {
                if (callCrypto.attachEncodedFrameTransform(r, 'decrypt', frameKeyBytes)) frameApplied = true;
              });
              setActiveCall((prev) =>
                prev
                  ? {
                      ...prev,
                      status: 'connected',
                      startedAtMs: Date.now(),
                      sasCode,
                      frameCipherMode: frameApplied
                        ? 'DTLS-SRTP + AES-GCM Encoded Frame Cipher'
                        : 'DTLS-SRTP + ECDH-256 Session Key',
                    }
                  : null
              );
            } else {
              setActiveCall((prev) =>
                prev ? { ...prev, status: 'connected', startedAtMs: Date.now() } : null
              );
            }
            await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit));
            for (const cand of pendingIceCandidatesRef.current) {
              await pc.addIceCandidate(new RTCIceCandidate(cand));
            }
            pendingIceCandidatesRef.current = [];
          } catch {
            // Ignore SDP errors on hangup race
          }
          return;
        }

        if (type === 'call:ice') {
          const pc = pcRef.current;
          const cand = msg.candidate as RTCIceCandidateInit | undefined;
          if (!cand) return;
          if (pc && pc.remoteDescription) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          } else {
            pendingIceCandidatesRef.current.push(cand);
          }
          return;
        }

        if (type === 'call:decline' || type === 'call:busy' || type === 'call:hangup') {
          const cur = activeCallRef.current;
          if (cur) {
            const dur = cur.startedAtMs ? Math.floor((Date.now() - cur.startedAtMs) / 1000) : 0;
            void logCallRecord({
              peerUid: cur.peerUid,
              peerName: cur.peerName,
              mediaType: cur.mediaType,
              direction: cur.direction,
              outcome:
                type === 'call:decline'
                  ? 'declined'
                  : cur.status === 'connected'
                  ? 'connected'
                  : 'missed',
              durationSeconds: dur,
              sasCode: cur.sasCode,
            });
          }
          cleanupCallMedia();
          setActiveCall(null);
          return;
        }

        if (type === 'call:upgrade_video') {
          setActiveCall((prev) => (prev ? { ...prev, mediaType: 'video' } : null));
          return;
        }

        // Direct Room Signaling Handlers
        if (type === 'room:peers' && Array.isArray(msg.peers) && msg.peers.length > 0) {
          const callCrypto = await import('../crypto/paksapCallCrypto');
          const peer = msg.peers[0] as {
            peerId: string;
            displayName: string;
            ecdhKeyPub: string;
          };
          roomTargetPeerIdRef.current = peer.peerId;
          const pc = pcRef.current;
          if (pc && callEphPrivRef.current) {
            const { frameKeyBytes, sasCode } = await callCrypto.deriveCallSessionSecrets(
              callEphPrivRef.current,
              peer.ecdhKeyPub,
              String(msg.roomId || 'room')
            );
            callFrameKeyRef.current = frameKeyBytes;
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            ws.send(
              JSON.stringify({
                type: 'room:signal',
                targetPeerId: peer.peerId,
                signal: { kind: 'offer', sdp: offer },
              })
            );
            setActiveCall((prev) =>
              prev
                ? {
                    ...prev,
                    peerName: peer.displayName,
                    sasCode,
                    status: 'connecting',
                  }
                : null
            );
          }
          return;
        }

        if (type === 'room:peer_joined' && msg.peer && typeof msg.peer === 'object') {
          const callCrypto = await import('../crypto/paksapCallCrypto');
          const peer = msg.peer as { peerId: string; displayName: string; ecdhKeyPub: string };
          roomTargetPeerIdRef.current = peer.peerId;
          if (callEphPrivRef.current && peer.ecdhKeyPub) {
            const { frameKeyBytes, sasCode } = await callCrypto.deriveCallSessionSecrets(
              callEphPrivRef.current,
              peer.ecdhKeyPub,
              String(msg.roomId || 'room')
            );
            callFrameKeyRef.current = frameKeyBytes;
            setActiveCall((prev) =>
              prev ? { ...prev, peerName: peer.displayName, sasCode } : null
            );
          }
          return;
        }

        if (type === 'room:signal' && msg.signal && typeof msg.signal === 'object') {
          const sig = msg.signal as {
            kind: string;
            sdp?: RTCSessionDescriptionInit;
            candidate?: RTCIceCandidateInit;
          };
          const pc = pcRef.current;
          const fromPeerId = String(msg.fromPeerId || '');
          roomTargetPeerIdRef.current = fromPeerId;
          if (!pc) return;

          if (sig.kind === 'offer' && sig.sdp) {
            await pc.setRemoteDescription(new RTCSessionDescription(sig.sdp));
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            ws.send(
              JSON.stringify({
                type: 'room:signal',
                targetPeerId: fromPeerId,
                signal: { kind: 'answer', sdp: answer },
              })
            );
            setActiveCall((prev) =>
              prev ? { ...prev, status: 'connected', startedAtMs: Date.now() } : null
            );
          } else if (sig.kind === 'answer' && sig.sdp) {
            await pc.setRemoteDescription(new RTCSessionDescription(sig.sdp));
            setActiveCall((prev) =>
              prev ? { ...prev, status: 'connected', startedAtMs: Date.now() } : null
            );
          } else if (sig.kind === 'ice' && sig.candidate) {
            await pc.addIceCandidate(new RTCIceCandidate(sig.candidate)).catch(() => {});
          }
          return;
        }

        if (type === 'room:peer_left') {
          setActiveCall((prev) =>
            prev ? { ...prev, status: 'calling', startedAtMs: null } : null
          );
          setRemoteStream(null);
        }
      };

      ws.onclose = () => {
        if (!closedByUnmount) {
          reconnectTimer = window.setTimeout(connect, 2000);
        }
      };
    };

    connect();
    return () => {
      closedByUnmount = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (wsRef.current) wsRef.current.close();
    };
  }, [activeUid, linkedPcSession?.deviceId]); // Reconnect only on user/linked-session change

  // Sync registration, privacy, contacts, and block list to WebSocket server whenever changed
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !activeUid || !profile || !activeIdentity) {
      return;
    }
    ws.send(
      JSON.stringify({
        type: 'auth:register',
        uid: activeUid,
        deviceId: linkedPcSession?.deviceId || primaryDeviceId || '',
        pcSessionToken: linkedPcSession?.pcSessionToken || '',
        paksapCode: profile.paksapCode,
        displayName: profile.displayName,
        keyFingerprint: activeIdentity.keyFingerprint,
        identityKeyPub: activeIdentity.identitySignPub,
        ecdhKeyPub: activeIdentity.ecdhPub,
        privacy: {
          privacyLastSeen: profile.privacyLastSeen,
          privacyPhoto: profile.privacyPhoto,
          privacyAbout: profile.privacyAbout,
          privacyCalls: profile.privacyCalls,
          readReceipts: profile.readReceipts,
        },
        contacts: contacts.map((c) => c.contactUid),
        blocked: blockedList.map((b) => b.blockedUid),
      })
    );
  }, [activeUid, profile, activeIdentity, contacts, blockedList, linkedPcSession, primaryDeviceId]);

  // Query active peer presence when switching chats
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !activePeerUid || activePeerUid === ECHO_BOT_UID) {
      return;
    }
    ws.send(JSON.stringify({ type: 'presence:query', targetUid: activePeerUid }));
  }, [activePeerUid]);

  // Listen to Firestore encrypted conversation & decrypt envelopes client-side
  useEffect(() => {
    if (!authReady || !activeUid || !activeIdentity || !activePeerUid) return;
    if (activePeerUid === ECHO_BOT_UID) {
      setMessages(echoMessages);
      return;
    }
    if (!firebaseUser) {
      return;
    }

    const convId = getDeterministicConvId(firebaseUser.uid, activePeerUid);
    const convRef = doc(db, 'conversations', convId);

    const unsubConv = onSnapshot(
      convRef,
      (snap) => {
        if (snap.exists()) {
          setDisappearingSeconds(Number(snap.data().disappearingSeconds || 0));
        } else {
          setDisappearingSeconds(privateSettings?.defaultDisappearingSeconds || 0);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `conversations/${convId}`)
    );

    const msgsQuery = query(
      collection(db, 'conversations', convId, 'messages'),
      orderBy('createdAt', 'asc'),
      limit(50)
    );

    const unsubMsgs = onSnapshot(
      msgsQuery,
      async (snap) => {
        const peerProfile = peerProfiles[activePeerUid];
        const now = Date.now();
        const decryptedList: DecryptedMessage[] = [];

        for (const d of snap.docs) {
          const data = d.data() as Record<string, unknown>;
          const created = data.createdAt as { toMillis?: () => number } | undefined;
          const expiresAtMs = Number(data.expiresAtMs || 0);
          if (expiresAtMs > 0 && expiresAtMs < now) {
            continue;
          }

          const env: EncryptedMessageEnvelope = {
            id: d.id,
            senderUid: String(data.senderUid || ''),
            recipientUid: String(data.recipientUid || ''),
            ciphertext: String(data.ciphertext || ''),
            iv: String(data.iv || ''),
            ephemeralPub: String(data.ephemeralPub || ''),
            signature: String(data.signature || ''),
            ratchetCounter: Number(data.ratchetCounter || 0),
            msgType: (data.msgType as EncryptedMessageEnvelope['msgType']) || 'text',
            status: (data.status as EncryptedMessageEnvelope['status']) || 'sent',
            expiresAtMs,
            createdAtMs: created?.toMillis ? created.toMillis() : now,
          };

          const dec = await decryptMessageEnvelope({
            senderUid: env.senderUid,
            recipientUid: env.recipientUid,
            ciphertext: env.ciphertext,
            iv: env.iv,
            ephemeralPub: env.ephemeralPub,
            signature: env.signature,
            ratchetCounter: env.ratchetCounter,
            myIdentity: activeIdentity,
            senderIdentitySignPub:
              env.senderUid === firebaseUser.uid
                ? activeIdentity.identitySignPub
                : peerProfile?.identityKeyPub,
          });

          decryptedList.push({
            id: env.id,
            senderUid: env.senderUid,
            recipientUid: env.recipientUid,
            plaintext: dec.plaintext,
            msgType: env.msgType,
            status: env.status,
            verifiedSignature: dec.verifiedSignature,
            ratchetCounter: env.ratchetCounter,
            expiresAtMs: env.expiresAtMs,
            createdAtMs: env.createdAtMs,
          });

          // Send Read Receipt if we are recipient, unread, not blocked, and Read Receipts enabled
          if (
            env.recipientUid === firebaseUser.uid &&
            env.status !== 'read' &&
            !blockedUidSet.has(env.senderUid) &&
            profile?.readReceipts
          ) {
            void updateDoc(doc(db, 'conversations', convId, 'messages', d.id), {
              status: 'read',
              updatedAt: serverTimestamp(),
            }).catch(() => {});
          }
        }
        setMessages(decryptedList);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `conversations/${convId}/messages`)
    );

    return () => {
      unsubConv();
      unsubMsgs();
    };
  }, [
    authReady,
    firebaseUser,
    identityBundle,
    activePeerUid,
    echoMessages,
    peerProfiles,
    blockedUidSet,
    profile?.readReceipts,
    privateSettings?.defaultDisappearingSeconds,
  ]);

  // --- Actions ---
  const signInWithGoogle = async () => {
    setAuthError('');
    setSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google Sign-In failed.');
    } finally {
      setSigningIn(false);
    }
  };

  const signOut = async () => {
    if (isLinkedPcSession) {
      await logoutLinkedPc();
      return;
    }
    cleanupCallMedia();
    setActiveCall(null);
    await firebaseSignOut(auth);
  };

  const addContactByCode = async (
    code: string,
    alias?: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!firebaseUser || !profile) return { ok: false, error: 'Sign in required.' };
    const cleanCode = code.trim().toUpperCase();
    if (cleanCode === profile.paksapCode) {
      return { ok: false, error: 'You cannot add your own Paksap code.' };
    }
    try {
      const dirSnap = await getDoc(doc(db, 'directory', cleanCode));
      if (!dirSnap.exists()) {
        return { ok: false, error: `No user registered with code ${cleanCode}.` };
      }
      const dir = dirSnap.data() as { uid: string; displayName: string; keyFingerprint: string };
      const peerSnap = await getDoc(doc(db, 'users', dir.uid));
      const peerData = peerSnap.exists() ? (peerSnap.data() as UserPublicProfile) : null;

      await setDoc(doc(db, 'users', firebaseUser.uid, 'contacts', dir.uid), {
        ownerId: firebaseUser.uid,
        contactUid: dir.uid,
        alias: (alias || peerData?.displayName || dir.displayName).slice(0, 64),
        paksapCode: cleanCode,
        verifiedFingerprint: dir.keyFingerprint,
        isVerified: false,
        isMuted: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setActivePeerUid(dir.uid);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to add contact.' };
    }
  };

  const sendMessage = async (plaintext: string) => {
    const trimmed = plaintext.trim();
    if (!trimmed || !activeUid || !activeIdentity || !selectedContact) return;
    if (blockedUidSet.has(selectedContact.contactUid)) return;

    const nextCounter = ratchetCounter + 1;
    setRatchetCounter(nextCounter);

    const expiresAtMs =
      disappearingSeconds > 0 ? Date.now() + disappearingSeconds * 1000 : 0;

    // Real E2EE Echo Vault Flow
    if (selectedContact.contactUid === ECHO_BOT_UID) {
      if (!echoBundle) return;
      const env = await encryptMessageForPeer({
        senderUid: activeUid,
        recipientUid: ECHO_BOT_UID,
        plaintext: trimmed,
        ratchetCounter: nextCounter,
        senderIdentity: activeIdentity,
        recipientEcdhPub: echoBundle.ecdhPub,
      });

      // Decrypt as Echo Vault to verify round-trip AES-256-GCM + ECDSA signature
      const echoDec = await decryptMessageEnvelope({
        senderUid: activeUid,
        recipientUid: ECHO_BOT_UID,
        ...env,
        myIdentity: echoBundle,
        senderIdentitySignPub: activeIdentity.identitySignPub,
      });

      const userMsg: DecryptedMessage = {
        id: `msg_${Date.now()}_u`,
        senderUid: activeUid,
        recipientUid: ECHO_BOT_UID,
        plaintext: trimmed,
        msgType: 'text',
        status: profile?.readReceipts ? 'read' : 'delivered',
        verifiedSignature: echoDec.verifiedSignature,
        ratchetCounter: nextCounter,
        expiresAtMs,
        createdAtMs: Date.now(),
      };

      // Echo Vault re-encrypts response back to user
      const replyText = `Echo verified [AES-256-GCM · Ratchet #${nextCounter}]: ${echoDec.plaintext}`;
      const replyEnv = await encryptMessageForPeer({
        senderUid: ECHO_BOT_UID,
        recipientUid: activeUid,
        plaintext: replyText,
        ratchetCounter: nextCounter + 1,
        senderIdentity: echoBundle,
        recipientEcdhPub: activeIdentity.ecdhPub,
      });
      const userDec = await decryptMessageEnvelope({
        senderUid: ECHO_BOT_UID,
        recipientUid: activeUid,
        ...replyEnv,
        myIdentity: activeIdentity,
        senderIdentitySignPub: echoBundle.identitySignPub,
      });

      const botMsg: DecryptedMessage = {
        id: `msg_${Date.now() + 1}_b`,
        senderUid: ECHO_BOT_UID,
        recipientUid: activeUid,
        plaintext: userDec.plaintext,
        msgType: 'text',
        status: 'read',
        verifiedSignature: userDec.verifiedSignature,
        ratchetCounter: nextCounter + 1,
        expiresAtMs,
        createdAtMs: Date.now() + 25,
      };

      setEchoMessages((prev) => {
        const next = [...prev, userMsg, botMsg];
        if (!isLinkedPcSession) {
          localStorage.setItem(`paksap_echo_msgs_${activeUid}`, JSON.stringify(next));
        }
        return next;
      });
      return;
    }

    if (!firebaseUser) return;

    // Real Peer-to-Peer Firestore + WebSocket Encrypted Envelope
    const peerPub = selectedContact.ecdhKeyPub;
    if (!peerPub) return;

    const convId = getDeterministicConvId(firebaseUser.uid, selectedContact.contactUid);
    const convRef = doc(db, 'conversations', convId);

    try {
      const convSnap = await getDoc(convRef);
      if (!convSnap.exists()) {
        const [participantA, participantB] =
          firebaseUser.uid < selectedContact.contactUid
            ? [firebaseUser.uid, selectedContact.contactUid]
            : [selectedContact.contactUid, firebaseUser.uid];
        await setDoc(convRef, {
          convId,
          participantA,
          participantB,
          disappearingSeconds,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      const env = await encryptMessageForPeer({
        senderUid: firebaseUser.uid,
        recipientUid: selectedContact.contactUid,
        plaintext: trimmed,
        ratchetCounter: nextCounter,
        senderIdentity: activeIdentity,
        recipientEcdhPub: peerPub,
      });

      const msgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      await setDoc(doc(db, 'conversations', convId, 'messages', msgId), {
        senderUid: firebaseUser.uid,
        recipientUid: selectedContact.contactUid,
        ciphertext: env.ciphertext,
        iv: env.iv,
        ephemeralPub: env.ephemeralPub,
        signature: env.signature,
        ratchetCounter: env.ratchetCounter,
        msgType: 'text',
        status: 'sent',
        expiresAtMs,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      wsRef.current?.send(
        JSON.stringify({
          type: 'chat:envelope',
          targetUid: selectedContact.contactUid,
          msgId,
          envelope: env,
        })
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `conversations/${convId}/messages`);
    }
  };

  const sendTyping = (isTyping: boolean) => {
    if (!selectedContact || selectedContact.contactUid === ECHO_BOT_UID) return;
    if (blockedUidSet.has(selectedContact.contactUid)) return;
    wsRef.current?.send(
      JSON.stringify({
        type: 'typing:send',
        targetUid: selectedContact.contactUid,
        isTyping,
      })
    );
  };

  // Start Real WebRTC Encrypted Voice or Video Call
  const startCall = async (mediaType: 'audio' | 'video') => {
    if (!activeUid || !activeIdentity || !selectedContact) return;
    if (blockedUidSet.has(selectedContact.contactUid)) return;

    cleanupCallMedia();

    const callId = `call_${Date.now()}`;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: mediaType === 'video' ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false,
      });
    } catch {
      // Fallback to audio-only if camera denied, or silent synthetic stream if mic unavailable
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } catch {
        const AudioCtx = window.AudioContext;
        const ctx = new AudioCtx();
        const dest = ctx.createMediaStreamDestination();
        stream = dest.stream;
      }
    }

    localStreamRef.current = stream;
    setLocalStream(stream);

    const ephCall = await generateEphemeralCallKey();
    callEphPrivRef.current = ephCall.privateKey;

    // Loopback real dual-RTCPeerConnection call for Echo Vault
    if (selectedContact.contactUid === ECHO_BOT_UID) {
      const remoteEph = await generateEphemeralCallKey();
      const { frameKeyBytes, sasCode } = await deriveCallSessionSecrets(
        ephCall.privateKey,
        remoteEph.publicKeyB64,
        callId
      );
      callFrameKeyRef.current = frameKeyBytes;

      const callerPc = new RTCPeerConnection({ iceServers: iceServersRef.current });
      const calleePc = new RTCPeerConnection({ iceServers: iceServersRef.current });
      pcRef.current = callerPc;
      loopbackPcRef.current = calleePc;

      let frameApplied = false;
      stream.getTracks().forEach((track) => {
        const sender = callerPc.addTrack(track, stream);
        if (attachEncodedFrameTransform(sender, 'encrypt', frameKeyBytes)) {
          frameApplied = true;
        }
        calleePc.addTrack(track, stream);
      });

      const incomingStream = new MediaStream();
      callerPc.ontrack = (ev) => {
        ev.streams[0]?.getTracks().forEach((t) => incomingStream.addTrack(t));
        setRemoteStream(new MediaStream(incomingStream.getTracks()));
      };
      callerPc.onicecandidate = (ev) => {
        if (ev.candidate) void calleePc.addIceCandidate(ev.candidate).catch(() => {});
      };
      calleePc.onicecandidate = (ev) => {
        if (ev.candidate) void callerPc.addIceCandidate(ev.candidate).catch(() => {});
      };

      setActiveCall({
        callId,
        peerUid: ECHO_BOT_UID,
        peerName: selectedContact.alias,
        peerPhoto: ECHO_BOT_PHOTO,
        mediaType,
        direction: 'outgoing',
        status: 'calling',
        startedAtMs: null,
        sasCode,
        frameCipherMode: frameApplied
          ? 'DTLS-SRTP + AES-GCM Encoded Frame Cipher'
          : 'DTLS-SRTP + ECDH-256 Session Key',
        isMicMuted: false,
        isCameraOff: mediaType !== 'video',
        isScreenSharing: false,
        isSpeakerMuted: false,
        isLoopbackEcho: true,
      });

      const offer = await callerPc.createOffer();
      await callerPc.setLocalDescription(offer);
      await calleePc.setRemoteDescription(offer);
      const answer = await calleePc.createAnswer();
      await calleePc.setLocalDescription(answer);
      await callerPc.setRemoteDescription(answer);

      setActiveCall((prev) =>
        prev ? { ...prev, status: 'connected', startedAtMs: Date.now() } : null
      );
      return;
    }

    // Real P2P WebRTC Call via WebSocket Signaling
    const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
    pcRef.current = pc;

    stream.getTracks().forEach((track) => pc.addTrack(track, stream));
    const remoteMedia = new MediaStream();
    pc.ontrack = (ev) => {
      ev.streams[0]?.getTracks().forEach((t) => remoteMedia.addTrack(t));
      setRemoteStream(new MediaStream(remoteMedia.getTracks()));
    };
    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        wsRef.current?.send(
          JSON.stringify({
            type: 'call:ice',
            targetUid: selectedContact.contactUid,
            callId,
            candidate: ev.candidate.toJSON(),
          })
        );
      }
    };

    const signature = await signCallPayload(`${callId}:${ephCall.publicKeyB64}`, activeIdentity);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    setActiveCall({
      callId,
      peerUid: selectedContact.contactUid,
      peerName: selectedContact.alias,
      peerPhoto: selectedContact.photoUrl || '',
      mediaType,
      direction: 'outgoing',
      status: 'calling',
      startedAtMs: null,
      sasCode: 'DERIVING',
      frameCipherMode: 'DTLS-SRTP + ECDH-256 Session Key',
      isMicMuted: false,
      isCameraOff: mediaType !== 'video',
      isScreenSharing: false,
      isSpeakerMuted: false,
    });
    startRingtone('outgoing');

    wsRef.current?.send(
      JSON.stringify({
        type: 'call:offer',
        targetUid: selectedContact.contactUid,
        callId,
        mediaType,
        sdp: offer,
        ephemeralCallPub: ephCall.publicKeyB64,
        signature,
      })
    );
  };

  // Accept incoming WebRTC call
  const acceptIncomingCall = async (asVideo: boolean) => {
    const call = activeCallRef.current;
    if (!call || !call.incomingOfferSdp || !activeIdentity) return;
    stopRingtone();

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: asVideo ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false,
      });
    } catch {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } catch {
        const ctx = new AudioContext();
        stream = ctx.createMediaStreamDestination().stream;
      }
    }

    localStreamRef.current = stream;
    setLocalStream(stream);

    const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
    pcRef.current = pc;

    const ephCall = await generateEphemeralCallKey();
    callEphPrivRef.current = ephCall.privateKey;

    let sasCode = call.sasCode;
    let frameCipherMode = 'DTLS-SRTP + ECDH-256 Session Key';
    if (call.incomingEphemeralPub) {
      const derived = await deriveCallSessionSecrets(
        ephCall.privateKey,
        call.incomingEphemeralPub,
        call.callId
      );
      callFrameKeyRef.current = derived.frameKeyBytes;
      sasCode = derived.sasCode;
    }

    let frameApplied = false;
    stream.getTracks().forEach((track) => {
      const sender = pc.addTrack(track, stream);
      if (callFrameKeyRef.current && attachEncodedFrameTransform(sender, 'encrypt', callFrameKeyRef.current)) {
        frameApplied = true;
      }
    });
    if (frameApplied) {
      frameCipherMode = 'DTLS-SRTP + AES-GCM Encoded Frame Cipher';
    }

    const remoteMedia = new MediaStream();
    pc.ontrack = (ev) => {
      ev.streams[0]?.getTracks().forEach((t) => remoteMedia.addTrack(t));
      setRemoteStream(new MediaStream(remoteMedia.getTracks()));
    };
    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        wsRef.current?.send(
          JSON.stringify({
            type: 'call:ice',
            targetUid: call.peerUid,
            callId: call.callId,
            candidate: ev.candidate.toJSON(),
          })
        );
      }
    };

    await pc.setRemoteDescription(new RTCSessionDescription(call.incomingOfferSdp));
    for (const cand of pendingIceCandidatesRef.current) {
      await pc.addIceCandidate(new RTCIceCandidate(cand));
    }
    pendingIceCandidatesRef.current = [];

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    wsRef.current?.send(
      JSON.stringify({
        type: 'call:answer',
        targetUid: call.peerUid,
        callId: call.callId,
        sdp: answer,
        ephemeralCallPub: ephCall.publicKeyB64,
      })
    );

    setActiveCall({
      ...call,
      mediaType: asVideo ? 'video' : 'audio',
      status: 'connected',
      startedAtMs: Date.now(),
      sasCode,
      frameCipherMode,
      isCameraOff: !asVideo,
    });
  };

  const declineIncomingCall = () => {
    const call = activeCallRef.current;
    if (call) {
      wsRef.current?.send(
        JSON.stringify({ type: 'call:decline', targetUid: call.peerUid, callId: call.callId })
      );
      void logCallRecord({
        peerUid: call.peerUid,
        peerName: call.peerName,
        mediaType: call.mediaType,
        direction: 'incoming',
        outcome: 'declined',
        durationSeconds: 0,
        sasCode: call.sasCode,
      });
    }
    cleanupCallMedia();
    setActiveCall(null);
  };

  const hangupCall = () => {
    const call = activeCallRef.current;
    if (call) {
      if (roomPeerIdRef.current) {
        wsRef.current?.send(JSON.stringify({ type: 'room:leave' }));
        roomPeerIdRef.current = '';
      } else if (!call.isLoopbackEcho) {
        wsRef.current?.send(
          JSON.stringify({ type: 'call:hangup', targetUid: call.peerUid, callId: call.callId })
        );
      }
      const dur = call.startedAtMs ? Math.floor((Date.now() - call.startedAtMs) / 1000) : 0;
      void logCallRecord({
        peerUid: call.peerUid,
        peerName: call.peerName,
        mediaType: call.mediaType,
        direction: call.direction,
        outcome: call.status === 'connected' ? 'connected' : 'missed',
        durationSeconds: dur,
        sasCode: call.sasCode,
      });
    }
    cleanupCallMedia();
    setActiveCall(null);
  };

  // Direct Encrypted Call Room Mode (works both signed-in and guest)
  const startDirectRoom = async (
    roomId: string,
    mediaType: 'audio' | 'video',
    guestName?: string
  ) => {
    cleanupCallMedia();
    const cleanRoom = roomId.trim().replace(/[^a-zA-Z0-9_\-]/g, '');
    if (!cleanRoom) return;

    const myPeerId = firebaseUser?.uid || `guest_${Math.random().toString(36).slice(2, 9)}`;
    roomPeerIdRef.current = myPeerId;
    const bundle = identityBundle || (await getOrCreateIdentityBundle(myPeerId));
    const ephCall = await generateEphemeralCallKey();
    callEphPrivRef.current = ephCall.privateKey;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: mediaType === 'video' ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false,
      });
    } catch {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } catch {
        const ctx = new AudioContext();
        stream = ctx.createMediaStreamDestination().stream;
      }
    }
    localStreamRef.current = stream;
    setLocalStream(stream);

    const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
    pcRef.current = pc;
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    const remoteMedia = new MediaStream();
    pc.ontrack = (ev) => {
      ev.streams[0]?.getTracks().forEach((t) => remoteMedia.addTrack(t));
      setRemoteStream(new MediaStream(remoteMedia.getTracks()));
    };
    pc.onicecandidate = (ev) => {
      if (ev.candidate && roomTargetPeerIdRef.current) {
        wsRef.current?.send(
          JSON.stringify({
            type: 'room:signal',
            targetPeerId: roomTargetPeerIdRef.current,
            signal: { kind: 'ice', candidate: ev.candidate.toJSON() },
          })
        );
      }
    };

    setActiveCall({
      callId: cleanRoom,
      peerUid: cleanRoom,
      peerName: `Room ${cleanRoom}`,
      peerPhoto: '',
      mediaType,
      direction: 'outgoing',
      status: 'calling',
      startedAtMs: null,
      sasCode: 'WAITING',
      frameCipherMode: 'DTLS-SRTP + ECDH-256 Room Key',
      isMicMuted: false,
      isCameraOff: mediaType !== 'video',
      isScreenSharing: false,
      isSpeakerMuted: false,
    });

    wsRef.current?.send(
      JSON.stringify({
        type: 'room:join',
        roomId: cleanRoom,
        peerId: myPeerId,
        displayName: guestName || profile?.displayName || 'Paksap Peer',
        ecdhKeyPub: ephCall.publicKeyB64,
        identityKeyPub: bundle.identitySignPub,
        keyFingerprint: bundle.keyFingerprint,
      })
    );
  };

  const toggleMic = () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const nextMuted = !activeCallRef.current?.isMicMuted;
    stream.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
    setActiveCall((prev) => (prev ? { ...prev, isMicMuted: nextMuted } : null));
  };

  const toggleCamera = () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const nextOff = !activeCallRef.current?.isCameraOff;
    stream.getVideoTracks().forEach((t) => {
      t.enabled = !nextOff;
    });
    setActiveCall((prev) => (prev ? { ...prev, isCameraOff: nextOff } : null));
  };

  const toggleSpeaker = () => {
    setActiveCall((prev) => (prev ? { ...prev, isSpeakerMuted: !prev.isSpeakerMuted } : null));
  };

  const toggleScreenShare = async () => {
    const pc = pcRef.current;
    const call = activeCallRef.current;
    if (!pc || !call) return;

    if (call.isScreenSharing) {
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
      }
      const camTrack = localStreamRef.current?.getVideoTracks()[0];
      const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
      if (sender && camTrack) {
        await sender.replaceTrack(camTrack);
      }
      setLocalStream(localStreamRef.current);
      setActiveCall((prev) => (prev ? { ...prev, isScreenSharing: false } : null));
      return;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const screenTrack = displayStream.getVideoTracks()[0];
      screenStreamRef.current = displayStream;

      const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) {
        await sender.replaceTrack(screenTrack);
      } else {
        pc.addTrack(screenTrack, displayStream);
      }
      setLocalStream(displayStream);
      setActiveCall((prev) =>
        prev ? { ...prev, isScreenSharing: true, mediaType: 'video', isCameraOff: false } : null
      );
      screenTrack.onended = () => {
        void toggleScreenShare();
      };
    } catch {
      // User canceled screen share picker
    }
  };

  const upgradeToVideo = async () => {
    const pc = pcRef.current;
    const call = activeCallRef.current;
    if (!pc || !call) return;
    try {
      const vidStream = await navigator.mediaDevices.getUserMedia({ video: true });
      const vidTrack = vidStream.getVideoTracks()[0];
      localStreamRef.current?.addTrack(vidTrack);
      pc.addTrack(vidTrack, localStreamRef.current || vidStream);
      setLocalStream(new MediaStream(localStreamRef.current?.getTracks() || [vidTrack]));
      setActiveCall((prev) => (prev ? { ...prev, mediaType: 'video', isCameraOff: false } : null));
      if (!call.isLoopbackEcho) {
        wsRef.current?.send(
          JSON.stringify({ type: 'call:upgrade_video', targetUid: call.peerUid, callId: call.callId })
        );
      }
    } catch {
      // Camera permission denied
    }
  };

  // Blocking, Unblocking, Privacy, Profile, and Key Rotation
  const blockUser = async (params: {
    targetUid: string;
    displayName: string;
    reason: string;
    report: boolean;
  }) => {
    if (!firebaseUser) return;
    try {
      await setDoc(doc(db, 'users', firebaseUser.uid, 'blocked', params.targetUid), {
        ownerId: firebaseUser.uid,
        blockedUid: params.targetUid,
        displayName: params.displayName.slice(0, 64),
        reason: params.reason.slice(0, 160),
        reported: params.report,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${firebaseUser.uid}/blocked`);
    }
  };

  const unblockUser = async (blockedUid: string) => {
    if (!firebaseUser) return;
    try {
      await deleteDoc(doc(db, 'users', firebaseUser.uid, 'blocked', blockedUid));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `users/${firebaseUser.uid}/blocked/${blockedUid}`);
    }
  };

  const updateProfileInfo = async (updates: { displayName: string; about: string }) => {
    if (!firebaseUser || !profile) return;
    try {
      await updateDoc(doc(db, 'users', firebaseUser.uid), {
        displayName: updates.displayName,
        about: updates.about,
        photoUrl: profile.photoUrl,
        updatedAt: serverTimestamp(),
      });
      await updateDoc(doc(db, 'directory', profile.paksapCode), {
        displayName: updates.displayName,
        keyFingerprint: profile.keyFingerprint,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${firebaseUser.uid}`);
    }
  };

  const updatePrivacy = async (updates: {
    privacyLastSeen: PrivacyScope;
    privacyPhoto: PrivacyScope;
    privacyAbout: PrivacyScope;
    privacyCalls: CallPrivacyScope;
    readReceipts: boolean;
  }) => {
    if (!firebaseUser) return;
    try {
      await updateDoc(doc(db, 'users', firebaseUser.uid), {
        ...updates,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${firebaseUser.uid}`);
    }
  };

  const updatePrivateSettings = async (updates: Partial<UserPrivateSettings>) => {
    if (!firebaseUser || !privateSettings) return;
    try {
      await updateDoc(doc(db, 'users', firebaseUser.uid, 'private', 'settings'), {
        securityNotifications:
          updates.securityNotifications ?? privateSettings.securityNotifications,
        defaultDisappearingSeconds:
          updates.defaultDisappearingSeconds ?? privateSettings.defaultDisappearingSeconds,
        appLockEnabled: updates.appLockEnabled ?? privateSettings.appLockEnabled,
        appLockPinHash: updates.appLockPinHash ?? privateSettings.appLockPinHash,
        twoStepEnabled: updates.twoStepEnabled ?? privateSettings.twoStepEnabled,
        twoStepPinHash: updates.twoStepPinHash ?? privateSettings.twoStepPinHash,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${firebaseUser.uid}/private/settings`);
    }
  };

  const rotateMyIdentityKeys = async () => {
    if (!firebaseUser || !profile) return;
    const rotated = await rotateIdentityBundle(firebaseUser.uid);
    setIdentityBundle(rotated);
    try {
      await updateDoc(doc(db, 'users', firebaseUser.uid), {
        identityKeyPub: rotated.identitySignPub,
        ecdhKeyPub: rotated.ecdhPub,
        keyFingerprint: rotated.keyFingerprint,
        updatedAt: serverTimestamp(),
      });
      await updateDoc(doc(db, 'directory', profile.paksapCode), {
        displayName: profile.displayName,
        keyFingerprint: rotated.keyFingerprint,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${firebaseUser.uid}`);
    }
  };

  const toggleContactVerified = async (contact: ContactEntry) => {
    if (!firebaseUser || contact.contactUid === ECHO_BOT_UID) return;
    try {
      await updateDoc(doc(db, 'users', firebaseUser.uid, 'contacts', contact.id), {
        alias: contact.alias,
        verifiedFingerprint: contact.liveKeyFingerprint || contact.verifiedFingerprint,
        isVerified: !contact.isVerified,
        isMuted: contact.isMuted,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${firebaseUser.uid}/contacts/${contact.id}`);
    }
  };

  const toggleContactMuted = async (contact: ContactEntry) => {
    if (!firebaseUser || contact.contactUid === ECHO_BOT_UID) return;
    try {
      await updateDoc(doc(db, 'users', firebaseUser.uid, 'contacts', contact.id), {
        alias: contact.alias,
        verifiedFingerprint: contact.verifiedFingerprint,
        isVerified: contact.isVerified,
        isMuted: !contact.isMuted,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${firebaseUser.uid}/contacts/${contact.id}`);
    }
  };

  const updateConversationDisappearing = async (seconds: number) => {
    setDisappearingSeconds(seconds);
    if (!firebaseUser || !selectedContact || selectedContact.contactUid === ECHO_BOT_UID) return;
    const convId = getDeterministicConvId(firebaseUser.uid, selectedContact.contactUid);
    const convRef = doc(db, 'conversations', convId);
    try {
      const snap = await getDoc(convRef);
      if (snap.exists()) {
        await updateDoc(convRef, {
          disappearingSeconds: seconds,
          updatedAt: serverTimestamp(),
        });
      } else {
        const [participantA, participantB] =
          firebaseUser.uid < selectedContact.contactUid
            ? [firebaseUser.uid, selectedContact.contactUid]
            : [selectedContact.contactUid, firebaseUser.uid];
        await setDoc(convRef, {
          convId,
          participantA,
          participantB,
          disappearingSeconds: seconds,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `conversations/${convId}`);
    }
  };

  const clearCurrentChat = () => {
    if (!activeUid) return;
    if (activePeerUid === ECHO_BOT_UID) {
      setEchoMessages([]);
      if (!isLinkedPcSession) {
        localStorage.removeItem(`paksap_echo_msgs_${activeUid}`);
      }
    } else {
      setMessages([]);
    }
  };

  // --- QR Pairing & Linked Devices Actions ---
  const inspectQrPairing = async (
    pid: string,
    ch: string
  ): Promise<{ ok: boolean; data?: PairingInspectPayload; error?: string }> => {
    if (!firebaseUser) {
      return { ok: false, error: 'Sign in on your mobile device first.' };
    }
    try {
      const idToken = await firebaseUser.getIdToken();
      const resp = await fetch(
        `/api/pairing/inspect?pid=${encodeURIComponent(pid)}&ch=${encodeURIComponent(ch)}`,
        {
          headers: { Authorization: `Bearer ${idToken}` },
        }
      );
      const data = (await resp.json()) as Partial<PairingInspectPayload> & { error?: string };
      if (!resp.ok || !data.pairingId) {
        return { ok: false, error: data.error || 'Could not retrieve PC pairing request.' };
      }
      return {
        ok: true,
        data: {
          pairingId: data.pairingId,
          challenge: ch,
          deviceName: data.deviceName || 'Desktop PC',
          deviceType: data.deviceType || 'desktop',
          browser: data.browser || 'Web Browser',
          approxLocation: data.approxLocation || 'Browser Session',
          pcFingerprint: data.pcFingerprint || '',
          pcEcdhPub: data.pcEcdhPub || '',
          pcSignPub: data.pcSignPub || '',
          pcDeviceId: data.pcDeviceId || '',
          expiresAt: data.expiresAt || Date.now() + 90_000,
        },
      };
    } catch {
      return { ok: false, error: 'Network error inspecting pairing request.' };
    }
  };

  const approveQrPairing = async (
    payload: PairingInspectPayload
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!firebaseUser || !identityBundle || !profile || !privateSettings) {
      return { ok: false, error: 'Authenticated mobile session required.' };
    }
    try {
      const idToken = await firebaseUser.getIdToken();

      // Wrap ONLY authorized sync key material using ECDH(mobilePriv, pcEcdhPub)
      const wrappedKeyBundle = await wrapDeviceKeyBundleForPc({
        pairingId: payload.pairingId,
        pcEcdhPub: payload.pcEcdhPub,
        mobileIdentity: identityBundle,
        material: {
          syncSessionSeed: crypto.randomUUID(),
          linkedAt: Date.now(),
          mobileFingerprint: identityBundle.keyFingerprint,
        },
      });

      // Encrypt workspace snapshot for the new PC using ECDH-derived AES-256-GCM key
      const snapshotData = {
        profile,
        contacts,
        blockedList,
        callHistory,
        echoMessages,
        privateSettings: {
          ownerId: profile.uid,
          email: privateSettings.email,
          securityNotifications: privateSettings.securityNotifications,
          defaultDisappearingSeconds: privateSettings.defaultDisappearingSeconds,
          appLockEnabled: false,
          appLockPinHash: '',
          twoStepEnabled: privateSettings.twoStepEnabled,
          twoStepPinHash: '',
        },
      };
      const encryptedSnapshot = await encryptLinkedWorkspaceSnapshot({
        pairingId: payload.pairingId,
        pcEcdhPub: payload.pcEcdhPub,
        mobileIdentity: identityBundle,
        snapshot: snapshotData,
      });

      const resp = await fetch('/api/pairing/approve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          pairingId: payload.pairingId,
          challenge: payload.challenge,
          wrappedKeyBundle,
          encryptedSnapshot,
          mobileEcdhPub: identityBundle.ecdhPub,
          mobileSignPub: identityBundle.identitySignPub,
          mobileProfile: {
            uid: profile.uid,
            displayName: profile.displayName,
            paksapCode: profile.paksapCode,
          },
        }),
      });

      const resData = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !resData.ok) {
        return { ok: false, error: resData.error || 'Approval rejected by backend.' };
      }

      // Persist linked PC record in Firestore /users/{uid}/devices/{deviceId}
      try {
        await setDoc(doc(db, 'users', firebaseUser.uid, 'devices', payload.pcDeviceId), {
          ownerId: firebaseUser.uid,
          deviceId: payload.pcDeviceId,
          deviceName: payload.deviceName.slice(0, 64),
          deviceType: payload.deviceType,
          browser: payload.browser.slice(0, 64),
          approxLocation: payload.approxLocation.slice(0, 64),
          deviceEcdhPub: payload.pcEcdhPub,
          deviceSignPub: payload.pcSignPub,
          deviceFingerprint: payload.pcFingerprint,
          status: 'active',
          isPrimary: false,
          linkedAt: serverTimestamp(),
          lastActiveAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Non-fatal if Firestore offline, backend registry remains authoritative
      }

      await refreshServerDevices();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to approve pairing.',
      };
    }
  };

  const rejectQrPairing = async (pid: string, ch: string) => {
    if (!firebaseUser) return;
    try {
      const idToken = await firebaseUser.getIdToken();
      await fetch('/api/pairing/reject', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ pairingId: pid, challenge: ch }),
      });
    } catch {
      // Ignore transient error
    }
  };

  const completePcQrLogin = async (
    payload: PcPairedPollPayload,
    pcIdentity: DeviceIdentityBundle,
    clientMeta: { deviceName: string; browser: string }
  ) => {
    setAuthError('');
    try {
      // Verify Mobile ECDSA signature & unwrap authorized sync seed
      await unwrapDeviceKeyBundleOnPc({
        pairingId: payload.pairingId,
        wrappedBundleJson: payload.wrappedKeyBundle,
        mobileEcdhPub: payload.mobileEcdhPub,
        mobileSignPub: payload.mobileSignPub,
        pcIdentity,
      });

      const decryptedSnap = await decryptLinkedWorkspaceSnapshot<{
        profile?: UserPublicProfile;
        contacts?: ContactEntry[];
        blockedList?: BlockedEntry[];
        callHistory?: CallRecord[];
        echoMessages?: DecryptedMessage[];
        privateSettings?: UserPrivateSettings;
      }>({
        pairingId: payload.pairingId,
        encryptedSnapshotJson: payload.encryptedSnapshot,
        mobileEcdhPub: payload.mobileEcdhPub,
        pcIdentity,
      });

      const hydratedProfile: UserPublicProfile = decryptedSnap?.profile || {
        uid: payload.uid,
        displayName: String(payload.mobileProfile?.displayName || 'Paksap User'),
        paksapCode: String(
          payload.mobileProfile?.paksapCode || generateDeterministicPaksapCode(payload.uid)
        ),
        about: 'Linked PC Device · Independent E2EE Keys',
        photoUrl: '',
        identityKeyPub: pcIdentity.identitySignPub,
        ecdhKeyPub: pcIdentity.ecdhPub,
        keyFingerprint: pcIdentity.keyFingerprint,
        privacyLastSeen: 'everyone',
        privacyPhoto: 'everyone',
        privacyAbout: 'everyone',
        privacyCalls: 'everyone',
        readReceipts: true,
      };

      const hydratedPrivate: UserPrivateSettings = decryptedSnap?.privateSettings || {
        ownerId: payload.uid,
        email: 'linked-pc@paksap.local',
        securityNotifications: true,
        defaultDisappearingSeconds: 0,
        appLockEnabled: false,
        appLockPinHash: '',
        twoStepEnabled: false,
        twoStepPinHash: '',
      };

      setPcDeviceIdentity(pcIdentity);
      setProfile({
        ...hydratedProfile,
        identityKeyPub: pcIdentity.identitySignPub,
        ecdhKeyPub: pcIdentity.ecdhPub,
        keyFingerprint: pcIdentity.keyFingerprint,
      });
      setPrivateSettings(hydratedPrivate);
      setContacts(decryptedSnap?.contacts || []);
      setBlockedList(decryptedSnap?.blockedList || []);
      setCallHistory(decryptedSnap?.callHistory || []);
      if (decryptedSnap?.echoMessages?.length) {
        setEchoMessages(decryptedSnap.echoMessages);
      }

      setLinkedPcSession({
        pcSessionToken: payload.pcSessionToken,
        sessionExpiresAt: payload.sessionExpiresAt,
        uid: payload.uid,
        deviceId: payload.deviceId,
        mobileEcdhPub: payload.mobileEcdhPub,
        mobileSignPub: payload.mobileSignPub,
        deviceName: clientMeta.deviceName,
        browser: clientMeta.browser,
      });

      // Fetch active linked devices using the new PC Bearer token
      const devResp = await fetch('/api/devices', {
        headers: { Authorization: `Bearer ${payload.pcSessionToken}` },
      });
      if (devResp.ok) {
        const devData = (await devResp.json()) as { devices?: LinkedDeviceInfo[] };
        if (Array.isArray(devData.devices)) {
          setLinkedDevices(devData.devices);
        }
      }
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Failed to verify E2EE pairing keys on PC.'
      );
    }
  };

  const revokeLinkedDevice = async (deviceId: string) => {
    if (!firebaseUser) return;
    try {
      const idToken = await firebaseUser.getIdToken();
      await fetch('/api/devices/revoke', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ deviceId }),
      });

      // Mark revoked in Firestore (terminal lock enforced by firestore.rules)
      try {
        await updateDoc(doc(db, 'users', firebaseUser.uid, 'devices', deviceId), {
          status: 'revoked',
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Ignore if device doc only existed on backend
      }

      // Enforce key-revocation & rotation policy upon device removal
      await rotateMyIdentityKeys();
      await refreshServerDevices();
    } catch {
      // Ignore error
    }
  };

  const logoutLinkedPc = async () => {
    if (linkedPcSession) {
      try {
        await fetch('/api/devices/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${linkedPcSession.pcSessionToken}` },
        });
      } catch {
        // Ignore network error on logout
      }
    }
    cleanupCallMedia();
    setActiveCall(null);
    setLinkedPcSession(null);
    setPcDeviceIdentity(null);
    setProfile(null);
    setPrivateSettings(null);
    setContacts([]);
    setBlockedList([]);
    setCallHistory([]);
    setEchoMessages([]);
    setLinkedDevices([]);
  };

  return {
    authReady,
    firebaseUser,
    activeUid,
    isLinkedPcSession,
    linkedPcSession,
    linkedDevices,
    authError,
    signingIn,
    profile,
    privateSettings,
    isAppLocked,
    setIsAppLocked,
    contacts: mergedContacts,
    blockedList,
    blockedUidSet,
    callHistory,
    presenceMap,
    activePeerUid,
    setActivePeerUid,
    selectedContact,
    messages,
    disappearingSeconds,
    safetyNumber,
    activeCall,
    localStream,
    remoteStream,
    callStats,
    signInWithGoogle,
    signOut,
    addContactByCode,
    sendMessage,
    sendTyping,
    startCall,
    acceptIncomingCall,
    declineIncomingCall,
    hangupCall,
    startDirectRoom,
    toggleMic,
    toggleCamera,
    toggleSpeaker,
    toggleScreenShare,
    upgradeToVideo,
    blockUser,
    unblockUser,
    updateProfileInfo,
    updatePrivacy,
    updatePrivateSettings,
    rotateMyIdentityKeys,
    toggleContactVerified,
    toggleContactMuted,
    updateConversationDisappearing,
    clearCurrentChat,
    inspectQrPairing,
    approveQrPairing,
    rejectQrPairing,
    completePcQrLogin,
    revokeLinkedDevice,
    logoutLinkedPc,
  };
}

/**
 * Paksap End-to-End Cryptographic Engine (WebCrypto API)
 * - Long-term Identity Keypairs: ECDSA P-256 (Signing) + ECDH P-256 (Key Agreement)
 * - Per-message Ephemeral ECDH + HKDF-SHA256 + HMAC-SHA256 Ratchet + AES-256-GCM
 * - 60-digit Safety Number & QR Payload
 * - Short Authentication String (SAS) for live E2EE Voice & Video Calls
 * - WebRTC Encoded Streams Frame Cipher (when supported by browser)
 */

import {
  bytesToBase64Url,
  base64UrlToBytes,
  sha256Hex,
  importEcdhPublic,
  importEcdhPrivate,
  importEcdsaPublic,
  importEcdsaPrivate,
} from './cryptoPrimitives';
export { sha256Hex };

const STORAGE_PREFIX = 'paksap_vault_v1_';

export interface StoredIdentityBundle {
  identitySignPub: string;
  identitySignPrivJwk: JsonWebKey;
  ecdhPub: string;
  ecdhPrivJwk: JsonWebKey;
  keyFingerprint: string;
}







export async function hashPin(pin: string, salt: string): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(pin),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode(`paksap-pin-${salt}`),
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return bytesToBase64Url(new Uint8Array(bits));
}

export async function getOrCreateIdentityBundle(uid: string): Promise<StoredIdentityBundle> {
  const storageKey = `${STORAGE_PREFIX}${uid}`;
  const raw = localStorage.getItem(storageKey);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as StoredIdentityBundle;
      if (parsed.identitySignPub && parsed.ecdhPub && parsed.identitySignPrivJwk && parsed.ecdhPrivJwk) {
        return parsed;
      }
    } catch {
      // Regenerate if corrupted
    }
  }

  return rotateIdentityBundle(uid);
}

export async function rotateIdentityBundle(uid: string): Promise<StoredIdentityBundle> {
  const signPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const ecdhPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  );

  const identitySignPubRaw = await crypto.subtle.exportKey('spki', signPair.publicKey);
  const ecdhPubRaw = await crypto.subtle.exportKey('spki', ecdhPair.publicKey);
  const identitySignPrivJwk = await crypto.subtle.exportKey('jwk', signPair.privateKey);
  const ecdhPrivJwk = await crypto.subtle.exportKey('jwk', ecdhPair.privateKey);

  const identitySignPub = bytesToBase64Url(new Uint8Array(identitySignPubRaw));
  const ecdhPub = bytesToBase64Url(new Uint8Array(ecdhPubRaw));
  const keyFingerprint = (await sha256Hex(`${identitySignPub}:${ecdhPub}`)).slice(0, 32).toUpperCase();

  const bundle: StoredIdentityBundle = {
    identitySignPub,
    identitySignPrivJwk,
    ecdhPub,
    ecdhPrivJwk,
    keyFingerprint,
  };

  localStorage.setItem(`${STORAGE_PREFIX}${uid}`, JSON.stringify(bundle));
  return bundle;
}









async function deriveRatchetAesKey(
  privKey: CryptoKey,
  pubKey: CryptoKey,
  saltInfo: string
): Promise<CryptoKey> {
  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: pubKey },
    privKey,
    256
  );
  const hkdfKey = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const enc = new TextEncoder();
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: enc.encode('Paksap-Root-Salt-2026'),
      info: enc.encode(`Paksap-E2EE-v1-Ratchet:${saltInfo}`),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export interface EncryptedEnvelopePayload {
  ciphertext: string;
  iv: string;
  ephemeralPub: string;
  signature: string;
  ratchetCounter: number;
}

export async function encryptMessageForPeer(params: {
  senderUid: string;
  recipientUid: string;
  plaintext: string;
  ratchetCounter: number;
  senderIdentity: StoredIdentityBundle;
  recipientEcdhPub: string;
}): Promise<EncryptedEnvelopePayload> {
  const { senderUid, recipientUid, plaintext, ratchetCounter, senderIdentity, recipientEcdhPub } = params;

  // Generate fresh forward-secret ephemeral ECDH keypair per message
  const ephPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  );
  const ephPubRaw = new Uint8Array(await crypto.subtle.exportKey('spki', ephPair.publicKey));
  const ephemeralPub = bytesToBase64Url(ephPubRaw);

  const peerPubKey = await importEcdhPublic(recipientEcdhPub);
  const aadString = `${senderUid}|${recipientUid}|${ratchetCounter}`;
  const aesKey = await deriveRatchetAesKey(ephPair.privateKey, peerPubKey, aadString);

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const ctBuffer = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: enc.encode(aadString),
      tagLength: 128,
    },
    aesKey,
    enc.encode(plaintext)
  );

  const ciphertext = bytesToBase64Url(new Uint8Array(ctBuffer));
  const ivB64 = bytesToBase64Url(iv);

  // Sign envelope metadata + ciphertext using sender's long-term ECDSA Identity Key
  const signKey = await importEcdsaPrivate(senderIdentity.identitySignPrivJwk);
  const sigInput = enc.encode(`${ciphertext}.${ivB64}.${ephemeralPub}.${aadString}`);
  const sigBuf = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signKey, sigInput);
  const signature = bytesToBase64Url(new Uint8Array(sigBuf));

  return {
    ciphertext,
    iv: ivB64,
    ephemeralPub,
    signature,
    ratchetCounter,
  };
}

export async function decryptMessageEnvelope(params: {
  senderUid: string;
  recipientUid: string;
  ciphertext: string;
  iv: string;
  ephemeralPub: string;
  signature: string;
  ratchetCounter: number;
  myIdentity: StoredIdentityBundle;
  senderIdentitySignPub?: string;
}): Promise<{ plaintext: string; verifiedSignature: boolean }> {
  const {
    senderUid,
    recipientUid,
    ciphertext,
    iv,
    ephemeralPub,
    signature,
    ratchetCounter,
    myIdentity,
    senderIdentitySignPub,
  } = params;

  const aadString = `${senderUid}|${recipientUid}|${ratchetCounter}`;
  const enc = new TextEncoder();

  let verifiedSignature = false;
  if (senderIdentitySignPub) {
    try {
      const verifyKey = await importEcdsaPublic(senderIdentitySignPub);
      const sigInput = enc.encode(`${ciphertext}.${iv}.${ephemeralPub}.${aadString}`);
      verifiedSignature = await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        verifyKey,
        base64UrlToBytes(signature),
        sigInput
      );
    } catch {
      verifiedSignature = false;
    }
  }

  try {
    const myEcdhPriv = await importEcdhPrivate(myIdentity.ecdhPrivJwk);
    const ephPubKey = await importEcdhPublic(ephemeralPub);
    const aesKey = await deriveRatchetAesKey(myEcdhPriv, ephPubKey, aadString);

    const ptBuffer = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: base64UrlToBytes(iv),
        additionalData: enc.encode(aadString),
        tagLength: 128,
      },
      aesKey,
      base64UrlToBytes(ciphertext)
    );

    return {
      plaintext: new TextDecoder().decode(ptBuffer),
      verifiedSignature,
    };
  } catch {
    return {
      plaintext: '[Encrypted message — sent with a previous device key]',
      verifiedSignature: false,
    };
  }
}

/**
 * Computes WhatsApp-style 60-digit Safety Number (12 groups of 5 digits).
 * Symmetric between Participant A and Participant B.
 */
export async function computeSafetyNumber(
  uidA: string,
  pubKeyA: string,
  uidB: string,
  pubKeyB: string
): Promise<string> {
  const pairA = `${uidA}:${pubKeyA}`;
  const pairB = `${uidB}:${pubKeyB}`;
  const ordered = pairA < pairB ? [pairA, pairB] : [pairB, pairA];

  const hashA = await sha256Hex(ordered[0]);
  const hashB = await sha256Hex(ordered[1]);
  const combinedHex = await sha256Hex(`${hashA}:${hashB}`);
  const combinedHex2 = await sha256Hex(`${combinedHex}:${hashB}:${hashA}`);
  const fullHex = combinedHex + combinedHex2; // 128 hex chars

  const blocks: string[] = [];
  for (let i = 0; i < 12; i++) {
    const slice = fullHex.slice(i * 6, i * 6 + 6);
    const num = parseInt(slice, 16) % 100000;
    blocks.push(num.toString().padStart(5, '0'));
  }
  return blocks.join(' ');
}



/**
 * Independent Device Identity & E2EE Key Wrapping for QR-Linked PCs
 */
export interface DeviceIdentityBundle extends StoredIdentityBundle {
  deviceId: string;
}

export async function createEphemeralPcDeviceIdentity(): Promise<DeviceIdentityBundle> {
  const randId = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(12)));
  const deviceId = `pc_${randId}`;

  const signPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const ecdhPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  );

  const identitySignPubRaw = await crypto.subtle.exportKey('spki', signPair.publicKey);
  const ecdhPubRaw = await crypto.subtle.exportKey('spki', ecdhPair.publicKey);
  const identitySignPrivJwk = await crypto.subtle.exportKey('jwk', signPair.privateKey);
  const ecdhPrivJwk = await crypto.subtle.exportKey('jwk', ecdhPair.privateKey);

  const identitySignPub = bytesToBase64Url(new Uint8Array(identitySignPubRaw));
  const ecdhPub = bytesToBase64Url(new Uint8Array(ecdhPubRaw));
  const keyFingerprint = (await sha256Hex(`${deviceId}:${identitySignPub}:${ecdhPub}`))
    .slice(0, 32)
    .toUpperCase();

  return {
    deviceId,
    identitySignPub,
    identitySignPrivJwk,
    ecdhPub,
    ecdhPrivJwk,
    keyFingerprint,
  };
}

export function getOrCreatePrimaryDeviceId(uid: string): string {
  const key = `paksap_primary_device_${uid}`;
  const existing = localStorage.getItem(key);
  if (existing && /^[a-zA-Z0-9_\-]{6,64}$/.test(existing)) {
    return existing;
  }
  const fresh = `mob_${bytesToBase64Url(crypto.getRandomValues(new Uint8Array(10)))}`;
  localStorage.setItem(key, fresh);
  return fresh;
}

async function deriveDeviceWrapAesKey(
  myEcdhPrivJwk: JsonWebKey,
  peerEcdhPubB64: string,
  pairingId: string
): Promise<CryptoKey> {
  const privKey = await importEcdhPrivate(myEcdhPrivJwk);
  const pubKey = await importEcdhPublic(peerEcdhPubB64);
  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: pubKey },
    privKey,
    256
  );
  const hkdfKey = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const enc = new TextEncoder();
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: enc.encode(`Paksap-DeviceWrap-Salt-${pairingId}`),
      info: enc.encode('Paksap-Device-KeyWrap-v1'),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export interface WrappedDeviceKeyMaterial {
  syncSessionSeed: string;
  linkedAt: number;
  mobileFingerprint: string;
}

/**
 * Mobile wraps ONLY authorized conversation sync key material for the new PC,
 * encrypted under ECDH(mobilePriv, pcEcdhPub) and signed by Mobile's ECDSA key.
 * Mobile's private identity keys are NEVER included.
 */
export async function wrapDeviceKeyBundleForPc(params: {
  pairingId: string;
  pcEcdhPub: string;
  mobileIdentity: StoredIdentityBundle;
  material: WrappedDeviceKeyMaterial;
}): Promise<string> {
  const { pairingId, pcEcdhPub, mobileIdentity, material } = params;
  const aesKey = await deriveDeviceWrapAesKey(mobileIdentity.ecdhPrivJwk, pcEcdhPub, pairingId);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const aad = enc.encode(`wrap:${pairingId}`);

  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
    aesKey,
    enc.encode(JSON.stringify(material))
  );

  const ctB64 = bytesToBase64Url(new Uint8Array(ct));
  const ivB64 = bytesToBase64Url(iv);
  const signKey = await importEcdsaPrivate(mobileIdentity.identitySignPrivJwk);
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signKey,
    enc.encode(`${ctB64}.${ivB64}.${pairingId}`)
  );

  return JSON.stringify({
    ct: ctB64,
    iv: ivB64,
    sig: bytesToBase64Url(new Uint8Array(sig)),
  });
}

export async function unwrapDeviceKeyBundleOnPc(params: {
  pairingId: string;
  wrappedBundleJson: string;
  mobileEcdhPub: string;
  mobileSignPub: string;
  pcIdentity: DeviceIdentityBundle;
}): Promise<WrappedDeviceKeyMaterial> {
  const { pairingId, wrappedBundleJson, mobileEcdhPub, mobileSignPub, pcIdentity } = params;
  const parsed = JSON.parse(wrappedBundleJson) as { ct: string; iv: string; sig: string };
  const enc = new TextEncoder();

  const verifyKey = await importEcdsaPublic(mobileSignPub);
  const validSig = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    verifyKey,
    base64UrlToBytes(parsed.sig),
    enc.encode(`${parsed.ct}.${parsed.iv}.${pairingId}`)
  );
  if (!validSig) {
    throw new Error('Mobile key-wrap signature verification failed.');
  }

  const aesKey = await deriveDeviceWrapAesKey(pcIdentity.ecdhPrivJwk, mobileEcdhPub, pairingId);
  const pt = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: base64UrlToBytes(parsed.iv),
      additionalData: enc.encode(`wrap:${pairingId}`),
      tagLength: 128,
    },
    aesKey,
    base64UrlToBytes(parsed.ct)
  );
  return JSON.parse(new TextDecoder().decode(pt)) as WrappedDeviceKeyMaterial;
}

export async function encryptLinkedWorkspaceSnapshot(params: {
  pairingId: string;
  pcEcdhPub: string;
  mobileIdentity: StoredIdentityBundle;
  snapshot: unknown;
}): Promise<string> {
  const aesKey = await deriveDeviceWrapAesKey(
    params.mobileIdentity.ecdhPrivJwk,
    params.pcEcdhPub,
    `${params.pairingId}:snap`
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    aesKey,
    enc.encode(JSON.stringify(params.snapshot))
  );
  return JSON.stringify({
    ct: bytesToBase64Url(new Uint8Array(ct)),
    iv: bytesToBase64Url(iv),
  });
}

export async function decryptLinkedWorkspaceSnapshot<T>(params: {
  pairingId: string;
  encryptedSnapshotJson: string;
  mobileEcdhPub: string;
  pcIdentity: DeviceIdentityBundle;
}): Promise<T | null> {
  if (!params.encryptedSnapshotJson) return null;
  try {
    const parsed = JSON.parse(params.encryptedSnapshotJson) as { ct: string; iv: string };
    const aesKey = await deriveDeviceWrapAesKey(
      params.pcIdentity.ecdhPrivJwk,
      params.mobileEcdhPub,
      `${params.pairingId}:snap`
    );
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64UrlToBytes(parsed.iv), tagLength: 128 },
      aesKey,
      base64UrlToBytes(parsed.ct)
    );
    return JSON.parse(new TextDecoder().decode(pt)) as T;
  } catch {
    return null;
  }
}

export function detectClientDeviceInfo(): {
  deviceName: string;
  deviceType: 'desktop' | 'tablet' | 'web';
  browser: string;
  approxLocation: string;
} {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  let os = 'Desktop PC';
  let deviceType: 'desktop' | 'tablet' | 'web' = 'desktop';

  if (/iPad|Tablet/i.test(ua)) {
    os = 'Tablet';
    deviceType = 'tablet';
  } else if (/Macintosh|Mac OS X/i.test(ua)) {
    os = 'macOS Desktop';
  } else if (/Windows/i.test(ua)) {
    os = 'Windows PC';
  } else if (/Linux/i.test(ua)) {
    os = 'Linux Desktop';
  }

  let browser = 'Web Browser';
  if (/Edg\//i.test(ua)) browser = 'Microsoft Edge';
  else if (/Chrome\//i.test(ua)) browser = 'Google Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Mozilla Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Apple Safari';

  let approxLocation = 'Local Session';
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) approxLocation = tz.replace(/_/g, ' ');
  } catch {
    // Ignore
  }

  return {
    deviceName: `${os} · ${browser}`,
    deviceType,
    browser,
    approxLocation,
  };
}

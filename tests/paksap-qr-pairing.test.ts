import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { createPaksapApp } from '../server.ts';
import {
  createEphemeralPcDeviceIdentity,
  decryptLinkedWorkspaceSnapshot,
  decryptMessageEnvelope,
  encryptLinkedWorkspaceSnapshot,
  encryptMessageForPeer,
  getOrCreateIdentityBundle,
  rotateIdentityBundle,
  unwrapDeviceKeyBundleOnPc,
  wrapDeviceKeyBundleForPc,
} from '../src/crypto/paksapCrypto.ts';

// Minimal in-memory localStorage shim for Node test runner so paksapCrypto.ts runs untouched
const memStorage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (k: string) => memStorage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memStorage.set(k, v);
    },
    removeItem: (k: string) => {
      memStorage.delete(k);
    },
    clear: () => memStorage.clear(),
  },
  configurable: true,
});

const TOKEN_TO_UID: Record<string, { uid: string; email: string; emailVerified: boolean }> = {
  'valid-mobile-token-alice': {
    uid: 'user_alice_001',
    email: 'alice@paksap.test',
    emailVerified: true,
  },
  'valid-mobile-token-bob': {
    uid: 'user_bob_002',
    email: 'bob@paksap.test',
    emailVerified: true,
  },
};

async function startTestServer(opts: { pairingTtlMs?: number; sessionTtlMs?: number } = {}) {
  const { server, wss, pairingEngine } = await createPaksapApp({
    pairingTtlMs: opts.pairingTtlMs ?? 90_000,
    sessionTtlMs: opts.sessionTtlMs ?? 60_000,
    verifyFirebaseIdToken: async (idToken: string) => {
      const hit = TOKEN_TO_UID[idToken];
      if (!hit) throw new Error('Invalid Firebase token');
      return hit;
    },
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;

  const close = async () => {
    for (const client of wss.clients) {
      client.terminate();
    }
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  return { baseUrl, wsUrl, pairingEngine, close };
}

async function waitForWsMessage(
  ws: WebSocket,
  predicate: (msg: Record<string, unknown>) => boolean,
  timeoutMs = 3000
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', handler);
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);

    const handler = (raw: WebSocket.RawData) => {
      try {
        const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (predicate(parsed)) {
          clearTimeout(timer);
          ws.off('message', handler);
          resolve(parsed);
        }
      } catch {
        // Ignore malformed
      }
    };
    ws.on('message', handler);
  });
}

async function createPcQr(baseUrl: string, name = 'Workstation Chrome') {
  const pcIdentity = await createEphemeralPcDeviceIdentity();
  const resp = await fetch(`${baseUrl}/api/pairing/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pcDeviceId: pcIdentity.deviceId,
      deviceName: name,
      deviceType: 'desktop',
      browser: 'Google Chrome',
      approxLocation: 'Karachi, PK',
      pcEcdhPub: pcIdentity.ecdhPub,
      pcSignPub: pcIdentity.identitySignPub,
      pcFingerprint: pcIdentity.keyFingerprint,
    }),
  });
  assert.equal(resp.status, 200);
  const created = (await resp.json()) as {
    pairingId: string;
    challenge: string;
    browserBindToken: string;
    expiresAt: number;
    qrPayload: string;
  };
  return { pcIdentity, created };
}

test('1. New PC pairing completes end-to-end and establishes authenticated PC session', async () => {
  const srv = await startTestServer();
  try {
    const mobileIdentity = await getOrCreateIdentityBundle('user_alice_001');
    const { pcIdentity, created } = await createPcQr(srv.baseUrl, 'Alice MacBook');

    // QR payload must NEVER contain private keys, Firebase tokens, or browserBindToken
    const qrParsed = JSON.parse(created.qrPayload) as Record<string, unknown>;
    assert.equal(qrParsed.app, 'paksap-link');
    assert.equal(qrParsed.pid, created.pairingId);
    assert.equal(qrParsed.ch, created.challenge);
    assert.equal(qrParsed.browserBindToken, undefined);

    // Mobile inspects QR
    const inspectResp = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
      { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
    );
    assert.equal(inspectResp.status, 200);
    const inspected = (await inspectResp.json()) as {
      pairingId: string;
      deviceName: string;
      pcEcdhPub: string;
    };
    assert.equal(inspected.deviceName, 'Alice MacBook');

    // Mobile wraps key material & approves
    const wrappedKeyBundle = await wrapDeviceKeyBundleForPc({
      pairingId: created.pairingId,
      pcEcdhPub: inspected.pcEcdhPub,
      mobileIdentity,
      material: {
        syncSessionSeed: 'seed-new-pc',
        linkedAt: Date.now(),
        mobileFingerprint: mobileIdentity.keyFingerprint,
      },
    });

    const approveResp = await fetch(`${srv.baseUrl}/api/pairing/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-mobile-token-alice',
      },
      body: JSON.stringify({
        pairingId: created.pairingId,
        challenge: created.challenge,
        wrappedKeyBundle,
        encryptedSnapshot: '',
        mobileEcdhPub: mobileIdentity.ecdhPub,
        mobileSignPub: mobileIdentity.identitySignPub,
        mobileProfile: { uid: 'user_alice_001', displayName: 'Alice' },
      }),
    });
    assert.equal(approveResp.status, 200);

    // Originating PC polls & claims session
    const pollResp = await fetch(`${srv.baseUrl}/api/pairing/poll?pid=${created.pairingId}`, {
      headers: { 'X-Paksap-Bind': created.browserBindToken },
    });
    assert.equal(pollResp.status, 200);
    const pollData = (await pollResp.json()) as {
      status: string;
      pcSessionToken: string;
      uid: string;
      wrappedKeyBundle: string;
      mobileEcdhPub: string;
      mobileSignPub: string;
    };
    assert.equal(pollData.status, 'approved');
    assert.equal(pollData.uid, 'user_alice_001');
    assert.ok(pollData.pcSessionToken.startsWith('paksap_pc.'));

    const unwrapped = await unwrapDeviceKeyBundleOnPc({
      pairingId: created.pairingId,
      wrappedBundleJson: pollData.wrappedKeyBundle,
      mobileEcdhPub: pollData.mobileEcdhPub,
      mobileSignPub: pollData.mobileSignPub,
      pcIdentity,
    });
    assert.equal(unwrapped.syncSessionSeed, 'seed-new-pc');

    // Verify PC session token authenticates /api/linked/session
    const sessResp = await fetch(`${srv.baseUrl}/api/linked/session`, {
      headers: { Authorization: `Bearer ${pollData.pcSessionToken}` },
    });
    assert.equal(sessResp.status, 200);
  } finally {
    await srv.close();
  }
});

test('2. Existing account pairing preserves contacts, blocked list, and profile via E2EE snapshot', async () => {
  const srv = await startTestServer();
  try {
    const mobileIdentity = await getOrCreateIdentityBundle('user_alice_001');
    const { pcIdentity, created } = await createPcQr(srv.baseUrl, 'Existing Account PC');

    const inspectResp = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
      { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
    );
    assert.equal(inspectResp.status, 200);

    const existingAccountSnapshot = {
      profile: {
        uid: 'user_alice_001',
        displayName: 'Alice Khan',
        paksapCode: 'PK-ALICE1',
      },
      contacts: [{ contactUid: 'user_bob_002', alias: 'Bob', paksapCode: 'PK-BOB002' }],
      blockedList: [{ blockedUid: 'spam_999', displayName: 'Spammer' }],
    };

    const wrappedKeyBundle = await wrapDeviceKeyBundleForPc({
      pairingId: created.pairingId,
      pcEcdhPub: pcIdentity.ecdhPub,
      mobileIdentity,
      material: {
        syncSessionSeed: 'existing-acct-seed',
        linkedAt: Date.now(),
        mobileFingerprint: mobileIdentity.keyFingerprint,
      },
    });

    const encryptedSnapshot = await encryptLinkedWorkspaceSnapshot({
      pairingId: created.pairingId,
      pcEcdhPub: pcIdentity.ecdhPub,
      mobileIdentity,
      snapshot: existingAccountSnapshot,
    });

    const approveResp = await fetch(`${srv.baseUrl}/api/pairing/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-mobile-token-alice',
      },
      body: JSON.stringify({
        pairingId: created.pairingId,
        challenge: created.challenge,
        wrappedKeyBundle,
        encryptedSnapshot,
        mobileEcdhPub: mobileIdentity.ecdhPub,
        mobileSignPub: mobileIdentity.identitySignPub,
      }),
    });
    assert.equal(approveResp.status, 200);

    const pollResp = await fetch(`${srv.baseUrl}/api/pairing/poll?pid=${created.pairingId}`, {
      headers: { 'X-Paksap-Bind': created.browserBindToken },
    });
    const pollData = (await pollResp.json()) as {
      encryptedSnapshot: string;
      mobileEcdhPub: string;
    };

    const decrypted = await decryptLinkedWorkspaceSnapshot<typeof existingAccountSnapshot>({
      pairingId: created.pairingId,
      encryptedSnapshotJson: pollData.encryptedSnapshot,
      mobileEcdhPub: pollData.mobileEcdhPub,
      pcIdentity,
    });

    assert.ok(decrypted);
    assert.equal(decrypted.profile.paksapCode, 'PK-ALICE1');
    assert.equal(decrypted.contacts[0].alias, 'Bob');
    assert.equal(decrypted.blockedList[0].blockedUid, 'spam_999');
  } finally {
    await srv.close();
  }
});

test('3. Successful QR scan notifies PC WebSocket in real time and returns device metadata', async () => {
  const srv = await startTestServer();
  try {
    const { created } = await createPcQr(srv.baseUrl, 'Desktop Firefox');

    const pcWs = new WebSocket(srv.wsUrl);
    await new Promise<void>((resolve) => pcWs.once('open', () => resolve()));
    pcWs.send(
      JSON.stringify({
        type: 'pairing:subscribe',
        pairingId: created.pairingId,
        browserBindToken: created.browserBindToken,
      })
    );

    const scannedEventPromise = waitForWsMessage(pcWs, (m) => m.type === 'pairing:scanned');

    const inspectResp = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
      { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
    );
    assert.equal(inspectResp.status, 200);
    const meta = (await inspectResp.json()) as {
      deviceName: string;
      browser: string;
      approxLocation: string;
    };
    assert.equal(meta.deviceName, 'Desktop Firefox');
    assert.equal(meta.browser, 'Google Chrome');
    assert.ok(meta.approxLocation.length > 0);

    const scannedEvent = await scannedEventPromise;
    assert.equal(scannedEvent.pairingId, created.pairingId);
    pcWs.close();
  } finally {
    await srv.close();
  }
});

test('4. QR expiration rejects late scans and reports expired status to PC', async () => {
  const srv = await startTestServer({ pairingTtlMs: 80 });
  try {
    const { created } = await createPcQr(srv.baseUrl, 'Expiring PC');
    await new Promise((r) => setTimeout(r, 120));

    const inspectResp = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
      { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
    );
    assert.equal(inspectResp.status, 410);

    const pollResp = await fetch(`${srv.baseUrl}/api/pairing/poll?pid=${created.pairingId}`, {
      headers: { 'X-Paksap-Bind': created.browserBindToken },
    });
    assert.equal(pollResp.status, 200);
    const pollData = (await pollResp.json()) as { status: string };
    assert.equal(pollData.status, 'expired');
  } finally {
    await srv.close();
  }
});

test('5. Reused QR code cannot be inspected, approved, or claimed twice (replay protection)', async () => {
  const srv = await startTestServer();
  try {
    const mobileIdentity = await getOrCreateIdentityBundle('user_alice_001');
    const { pcIdentity, created } = await createPcQr(srv.baseUrl, 'Replay Test PC');

    const wrappedKeyBundle = await wrapDeviceKeyBundleForPc({
      pairingId: created.pairingId,
      pcEcdhPub: pcIdentity.ecdhPub,
      mobileIdentity,
      material: {
        syncSessionSeed: 'one-time-seed',
        linkedAt: Date.now(),
        mobileFingerprint: mobileIdentity.keyFingerprint,
      },
    });

    const inspectResp = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
      { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
    );
    assert.equal(inspectResp.status, 200);

    const approve1 = await fetch(`${srv.baseUrl}/api/pairing/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-mobile-token-alice',
      },
      body: JSON.stringify({
        pairingId: created.pairingId,
        challenge: created.challenge,
        wrappedKeyBundle,
        mobileEcdhPub: mobileIdentity.ecdhPub,
        mobileSignPub: mobileIdentity.identitySignPub,
      }),
    });
    assert.equal(approve1.status, 200);

    // Replay inspect
    const inspectReplay = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
      { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
    );
    assert.equal(inspectReplay.status, 409);

    // Replay approve
    const approveReplay = await fetch(`${srv.baseUrl}/api/pairing/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-mobile-token-alice',
      },
      body: JSON.stringify({
        pairingId: created.pairingId,
        challenge: created.challenge,
        wrappedKeyBundle,
        mobileEcdhPub: mobileIdentity.ecdhPub,
        mobileSignPub: mobileIdentity.identitySignPub,
      }),
    });
    assert.equal(approveReplay.status, 409);

    // Claim once -> 200, second poll claim -> 409
    const poll1 = await fetch(`${srv.baseUrl}/api/pairing/poll?pid=${created.pairingId}`, {
      headers: { 'X-Paksap-Bind': created.browserBindToken },
    });
    assert.equal(poll1.status, 200);

    const poll2 = await fetch(`${srv.baseUrl}/api/pairing/poll?pid=${created.pairingId}`, {
      headers: { 'X-Paksap-Bind': created.browserBindToken },
    });
    assert.equal(poll2.status, 409);
  } finally {
    await srv.close();
  }
});

test('6. Unauthorised pairing attempts (unauthenticated, forged token, wrong bind, hijacked user) are rejected', async () => {
  const srv = await startTestServer();
  try {
    const mobileIdentity = await getOrCreateIdentityBundle('user_alice_001');
    const { pcIdentity, created } = await createPcQr(srv.baseUrl, 'Auth Guard PC');

    // No auth header on inspect
    const noAuthInspect = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`
    );
    assert.equal(noAuthInspect.status, 401);

    // Forged Firebase token on approve
    const badAuthApprove = await fetch(`${srv.baseUrl}/api/pairing/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer forged-attacker-jwt',
      },
      body: JSON.stringify({
        pairingId: created.pairingId,
        challenge: created.challenge,
        wrappedKeyBundle: 'dummy-encrypted-payload',
        mobileEcdhPub: mobileIdentity.ecdhPub,
        mobileSignPub: mobileIdentity.identitySignPub,
      }),
    });
    assert.equal(badAuthApprove.status, 401);

    // Wrong browserBindToken on poll
    const badBindPoll = await fetch(`${srv.baseUrl}/api/pairing/poll?pid=${created.pairingId}`, {
      headers: { 'X-Paksap-Bind': 'attacker-stolen-or-guessed-bind' },
    });
    assert.equal(badBindPoll.status, 403);

    // Unauthenticated /api/devices
    const unauthDevices = await fetch(`${srv.baseUrl}/api/devices`);
    assert.equal(unauthDevices.status, 401);

    // Alice scans, Bob tries to hijack approval -> 403
    const aliceInspect = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
      { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
    );
    assert.equal(aliceInspect.status, 200);

    const bobHijack = await fetch(`${srv.baseUrl}/api/pairing/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-mobile-token-bob',
      },
      body: JSON.stringify({
        pairingId: created.pairingId,
        challenge: created.challenge,
        wrappedKeyBundle: JSON.stringify({ ct: 'abc', iv: 'def', sig: 'ghi' }),
        mobileEcdhPub: pcIdentity.ecdhPub,
        mobileSignPub: pcIdentity.identitySignPub,
      }),
    });
    assert.equal(bobHijack.status, 403);
  } finally {
    await srv.close();
  }
});

test('7. User rejects pairing on mobile and notifies PC immediately', async () => {
  const srv = await startTestServer();
  try {
    const { created } = await createPcQr(srv.baseUrl, 'Rejected PC');

    const pcWs = new WebSocket(srv.wsUrl);
    await new Promise<void>((resolve) => pcWs.once('open', () => resolve()));
    pcWs.send(
      JSON.stringify({
        type: 'pairing:subscribe',
        pairingId: created.pairingId,
        browserBindToken: created.browserBindToken,
      })
    );

    const rejectPromise = waitForWsMessage(pcWs, (m) => m.type === 'pairing:rejected');

    const inspectResp = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
      { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
    );
    assert.equal(inspectResp.status, 200);

    const rejectResp = await fetch(`${srv.baseUrl}/api/pairing/reject`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-mobile-token-alice',
      },
      body: JSON.stringify({ pairingId: created.pairingId, challenge: created.challenge }),
    });
    assert.equal(rejectResp.status, 200);

    const wsEvent = await rejectPromise;
    assert.equal(wsEvent.pairingId, created.pairingId);

    const pollResp = await fetch(`${srv.baseUrl}/api/pairing/poll?pid=${created.pairingId}`, {
      headers: { 'X-Paksap-Bind': created.browserBindToken },
    });
    const pollData = (await pollResp.json()) as { status: string };
    assert.equal(pollData.status, 'rejected');

    pcWs.close();
  } finally {
    await srv.close();
  }
});

test('8. User logs out from PC and revokes its own authentication session', async () => {
  const srv = await startTestServer();
  try {
    const mobileIdentity = await getOrCreateIdentityBundle('user_alice_001');
    const { pcIdentity, created } = await createPcQr(srv.baseUrl, 'Logout PC');
    const wrappedKeyBundle = await wrapDeviceKeyBundleForPc({
      pairingId: created.pairingId,
      pcEcdhPub: pcIdentity.ecdhPub,
      mobileIdentity,
      material: { syncSessionSeed: 's', linkedAt: Date.now(), mobileFingerprint: mobileIdentity.keyFingerprint },
    });
    const inspectResp = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
      { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
    );
    assert.equal(inspectResp.status, 200);

    await fetch(`${srv.baseUrl}/api/pairing/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-mobile-token-alice' },
      body: JSON.stringify({
        pairingId: created.pairingId,
        challenge: created.challenge,
        wrappedKeyBundle,
        mobileEcdhPub: mobileIdentity.ecdhPub,
        mobileSignPub: mobileIdentity.identitySignPub,
      }),
    });
    const pollData = (await (
      await fetch(`${srv.baseUrl}/api/pairing/poll?pid=${created.pairingId}`, {
        headers: { 'X-Paksap-Bind': created.browserBindToken },
      })
    ).json()) as { pcSessionToken: string };

    // Logout from PC
    const logoutResp = await fetch(`${srv.baseUrl}/api/devices/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${pollData.pcSessionToken}` },
    });
    assert.equal(logoutResp.status, 200);

    // Subsequent PC request is rejected
    const afterLogout = await fetch(`${srv.baseUrl}/api/linked/session`, {
      headers: { Authorization: `Bearer ${pollData.pcSessionToken}` },
    });
    assert.equal(afterLogout.status, 401);
  } finally {
    await srv.close();
  }
});

test('9. User removes a linked PC from mobile: session revoked, WS terminated, list updated', async () => {
  const srv = await startTestServer();
  try {
    const mobileIdentity = await getOrCreateIdentityBundle('user_alice_001');
    const { pcIdentity, created } = await createPcQr(srv.baseUrl, 'Revoked PC');
    const wrappedKeyBundle = await wrapDeviceKeyBundleForPc({
      pairingId: created.pairingId,
      pcEcdhPub: pcIdentity.ecdhPub,
      mobileIdentity,
      material: { syncSessionSeed: 's', linkedAt: Date.now(), mobileFingerprint: mobileIdentity.keyFingerprint },
    });
    const inspectResp = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
      { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
    );
    assert.equal(inspectResp.status, 200);

    await fetch(`${srv.baseUrl}/api/pairing/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-mobile-token-alice' },
      body: JSON.stringify({
        pairingId: created.pairingId,
        challenge: created.challenge,
        wrappedKeyBundle,
        mobileEcdhPub: mobileIdentity.ecdhPub,
        mobileSignPub: mobileIdentity.identitySignPub,
      }),
    });
    const pollData = (await (
      await fetch(`${srv.baseUrl}/api/pairing/poll?pid=${created.pairingId}`, {
        headers: { 'X-Paksap-Bind': created.browserBindToken },
      })
    ).json()) as { pcSessionToken: string; deviceId: string };

    // PC connects WebSocket using its pcSessionToken
    const pcWs = new WebSocket(srv.wsUrl);
    await new Promise<void>((resolve) => pcWs.once('open', () => resolve()));
    const readyPromise = waitForWsMessage(pcWs, (m) => m.type === 'auth:ready');
    pcWs.send(
      JSON.stringify({
        type: 'auth:register',
        pcSessionToken: pollData.pcSessionToken,
        paksapCode: 'PK-ALICE1',
        displayName: 'Alice',
      })
    );
    await readyPromise;

    const revokedWsPromise = waitForWsMessage(pcWs, (m) => m.type === 'session:revoked');

    // Mobile revokes the PC
    const revokeResp = await fetch(`${srv.baseUrl}/api/devices/revoke`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-mobile-token-alice',
      },
      body: JSON.stringify({ deviceId: pollData.deviceId }),
    });
    assert.equal(revokeResp.status, 200);

    const revokedMsg = await revokedWsPromise;
    assert.equal(revokedMsg.deviceId, pollData.deviceId);

    // Subsequent HTTP requests with revoked PC token fail
    const afterRevoke = await fetch(`${srv.baseUrl}/api/linked/session`, {
      headers: { Authorization: `Bearer ${pollData.pcSessionToken}` },
    });
    assert.equal(afterRevoke.status, 401);

    // Linked devices list marks device as revoked
    const listResp = await fetch(`${srv.baseUrl}/api/devices`, {
      headers: { Authorization: 'Bearer valid-mobile-token-alice' },
    });
    const listData = (await listResp.json()) as { devices: Array<{ deviceId: string; status: string }> };
    const found = listData.devices.find((d) => d.deviceId === pollData.deviceId);
    assert.equal(found?.status, 'revoked');

    pcWs.close();
  } finally {
    await srv.close();
  }
});

test('10. PC session expiration rejects expired PC token and updates device status', async () => {
  const srv = await startTestServer({ sessionTtlMs: 100 });
  try {
    const mobileIdentity = await getOrCreateIdentityBundle('user_alice_001');
    const { pcIdentity, created } = await createPcQr(srv.baseUrl, 'Short TTL PC');
    const wrappedKeyBundle = await wrapDeviceKeyBundleForPc({
      pairingId: created.pairingId,
      pcEcdhPub: pcIdentity.ecdhPub,
      mobileIdentity,
      material: { syncSessionSeed: 's', linkedAt: Date.now(), mobileFingerprint: mobileIdentity.keyFingerprint },
    });
    const inspectResp = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
      { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
    );
    assert.equal(inspectResp.status, 200);

    await fetch(`${srv.baseUrl}/api/pairing/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-mobile-token-alice' },
      body: JSON.stringify({
        pairingId: created.pairingId,
        challenge: created.challenge,
        wrappedKeyBundle,
        mobileEcdhPub: mobileIdentity.ecdhPub,
        mobileSignPub: mobileIdentity.identitySignPub,
      }),
    });
    const pollData = (await (
      await fetch(`${srv.baseUrl}/api/pairing/poll?pid=${created.pairingId}`, {
        headers: { 'X-Paksap-Bind': created.browserBindToken },
      })
    ).json()) as { pcSessionToken: string; deviceId: string };

    await new Promise((r) => setTimeout(r, 140));

    const expiredResp = await fetch(`${srv.baseUrl}/api/linked/session`, {
      headers: { Authorization: `Bearer ${pollData.pcSessionToken}` },
    });
    assert.equal(expiredResp.status, 401);

    const listResp = await fetch(`${srv.baseUrl}/api/devices`, {
      headers: { Authorization: 'Bearer valid-mobile-token-alice' },
    });
    const listData = (await listResp.json()) as { devices: Array<{ deviceId: string; status: string }> };
    assert.equal(listData.devices.find((d) => d.deviceId === pollData.deviceId)?.status, 'expired');
  } finally {
    await srv.close();
  }
});

test('11. Multiple linked devices operate independently; revoking one leaves others active', async () => {
  const srv = await startTestServer();
  try {
    const mobileIdentity = await getOrCreateIdentityBundle('user_alice_001');

    const pairDevice = async (label: string) => {
      const { pcIdentity, created } = await createPcQr(srv.baseUrl, label);
      const inspectResp = await fetch(
        `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
        { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
      );
      assert.equal(inspectResp.status, 200);

      const wrappedKeyBundle = await wrapDeviceKeyBundleForPc({
        pairingId: created.pairingId,
        pcEcdhPub: pcIdentity.ecdhPub,
        mobileIdentity,
        material: { syncSessionSeed: label, linkedAt: Date.now(), mobileFingerprint: mobileIdentity.keyFingerprint },
      });
      await fetch(`${srv.baseUrl}/api/pairing/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-mobile-token-alice' },
        body: JSON.stringify({
          pairingId: created.pairingId,
          challenge: created.challenge,
          wrappedKeyBundle,
          mobileEcdhPub: mobileIdentity.ecdhPub,
          mobileSignPub: mobileIdentity.identitySignPub,
        }),
      });
      return (await (
        await fetch(`${srv.baseUrl}/api/pairing/poll?pid=${created.pairingId}`, {
          headers: { 'X-Paksap-Bind': created.browserBindToken },
        })
      ).json()) as { pcSessionToken: string; deviceId: string };
    };

    const pc1 = await pairDevice('Office Desktop');
    const pc2 = await pairDevice('Home Laptop');
    assert.notEqual(pc1.deviceId, pc2.deviceId);

    // Revoke PC 1 only
    await fetch(`${srv.baseUrl}/api/devices/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-mobile-token-alice' },
      body: JSON.stringify({ deviceId: pc1.deviceId }),
    });

    assert.equal(
      (await fetch(`${srv.baseUrl}/api/linked/session`, { headers: { Authorization: `Bearer ${pc1.pcSessionToken}` } })).status,
      401
    );
    assert.equal(
      (await fetch(`${srv.baseUrl}/api/linked/session`, { headers: { Authorization: `Bearer ${pc2.pcSessionToken}` } })).status,
      200
    );
  } finally {
    await srv.close();
  }
});

test('12. Network interruption during pairing recovers cleanly via polling fallback', async () => {
  const srv = await startTestServer();
  try {
    const mobileIdentity = await getOrCreateIdentityBundle('user_alice_001');
    const { pcIdentity, created } = await createPcQr(srv.baseUrl, 'Resilient PC');

    // PC opens WebSocket, then drops due to network interruption before approval
    const pcWs = new WebSocket(srv.wsUrl);
    await new Promise<void>((resolve) => pcWs.once('open', () => resolve()));
    pcWs.send(
      JSON.stringify({
        type: 'pairing:subscribe',
        pairingId: created.pairingId,
        browserBindToken: created.browserBindToken,
      })
    );
    pcWs.terminate();

    // Mobile approves while PC WebSocket is offline
    const wrappedKeyBundle = await wrapDeviceKeyBundleForPc({
      pairingId: created.pairingId,
      pcEcdhPub: pcIdentity.ecdhPub,
      mobileIdentity,
      material: { syncSessionSeed: 'resilient-seed', linkedAt: Date.now(), mobileFingerprint: mobileIdentity.keyFingerprint },
    });
    const inspectResp = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
      { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
    );
    assert.equal(inspectResp.status, 200);

    const approveResp = await fetch(`${srv.baseUrl}/api/pairing/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-mobile-token-alice' },
      body: JSON.stringify({
        pairingId: created.pairingId,
        challenge: created.challenge,
        wrappedKeyBundle,
        mobileEcdhPub: mobileIdentity.ecdhPub,
        mobileSignPub: mobileIdentity.identitySignPub,
      }),
    });
    assert.equal(approveResp.status, 200);

    // PC recovers via authenticated HTTP polling with browserBindToken
    const pollResp = await fetch(`${srv.baseUrl}/api/pairing/poll?pid=${created.pairingId}`, {
      headers: { 'X-Paksap-Bind': created.browserBindToken },
    });
    assert.equal(pollResp.status, 200);
    const pollData = (await pollResp.json()) as { status: string; pcSessionToken: string };
    assert.equal(pollData.status, 'approved');
    assert.ok(pollData.pcSessionToken);
  } finally {
    await srv.close();
  }
});

test('13. Two simultaneous pairing approvals allow exactly one winner and reject the race attempt', async () => {
  const srv = await startTestServer();
  try {
    const mobileIdentity = await getOrCreateIdentityBundle('user_alice_001');
    const { pcIdentity, created } = await createPcQr(srv.baseUrl, 'Race PC');
    const wrappedKeyBundle = await wrapDeviceKeyBundleForPc({
      pairingId: created.pairingId,
      pcEcdhPub: pcIdentity.ecdhPub,
      mobileIdentity,
      material: { syncSessionSeed: 'race-seed', linkedAt: Date.now(), mobileFingerprint: mobileIdentity.keyFingerprint },
    });

    const inspectResp = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
      { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
    );
    assert.equal(inspectResp.status, 200);

    const body = JSON.stringify({
      pairingId: created.pairingId,
      challenge: created.challenge,
      wrappedKeyBundle,
      mobileEcdhPub: mobileIdentity.ecdhPub,
      mobileSignPub: mobileIdentity.identitySignPub,
    });

    const [r1, r2] = await Promise.all([
      fetch(`${srv.baseUrl}/api/pairing/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-mobile-token-alice' },
        body,
      }),
      fetch(`${srv.baseUrl}/api/pairing/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-mobile-token-alice' },
        body,
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 409]);
  } finally {
    await srv.close();
  }
});

test('14. Encryption integrity: independent PC keys, no leaked private keys, tamper rejection, and post-revocation key rotation', async () => {
  const mobileIdentity = await getOrCreateIdentityBundle('user_alice_001');
  const pcIdentity = await createEphemeralPcDeviceIdentity();

  // Independent keypairs
  assert.notEqual(pcIdentity.ecdhPub, mobileIdentity.ecdhPub);
  assert.notEqual(pcIdentity.identitySignPub, mobileIdentity.identitySignPub);
  assert.notEqual(pcIdentity.keyFingerprint, mobileIdentity.keyFingerprint);

  const wrapped = await wrapDeviceKeyBundleForPc({
    pairingId: 'pair_integrity_1',
    pcEcdhPub: pcIdentity.ecdhPub,
    mobileIdentity,
    material: {
      syncSessionSeed: 'sync-secret-seed',
      linkedAt: Date.now(),
      mobileFingerprint: mobileIdentity.keyFingerprint,
    },
  });

  // Wrapped bundle must NOT contain raw private JWKs
  assert.equal(wrapped.includes('"d"'), false);
  assert.equal(wrapped.includes('sync-secret-seed'), false);

  // Tampered ciphertext/signature must fail verification on PC
  const parsedWrap = JSON.parse(wrapped) as { ct: string; iv: string; sig: string };
  const tamperedWrap = JSON.stringify({ ...parsedWrap, ct: 'AAAA' + parsedWrap.ct.slice(4) });
  await assert.rejects(() =>
    unwrapDeviceKeyBundleOnPc({
      pairingId: 'pair_integrity_1',
      wrappedBundleJson: tamperedWrap,
      mobileEcdhPub: mobileIdentity.ecdhPub,
      mobileSignPub: mobileIdentity.identitySignPub,
      pcIdentity,
    })
  );

  // Key revocation & rotation: after rotating mobile keys, new messages encrypted to rotated mobile key cannot be decrypted by revoked PC
  const rotatedMobile = await rotateIdentityBundle('user_alice_001');
  assert.notEqual(rotatedMobile.ecdhPub, mobileIdentity.ecdhPub);

  const bobIdentity = await getOrCreateIdentityBundle('user_bob_002');
  const postRevocationEnvelope = await encryptMessageForPeer({
    senderUid: 'user_bob_002',
    recipientUid: 'user_alice_001',
    plaintext: 'Confidential after PC removal',
    ratchetCounter: 1,
    senderIdentity: bobIdentity,
    recipientEcdhPub: rotatedMobile.ecdhPub,
  });

  // Revoked PC tries to decrypt message sent to rotated Mobile key -> fails cleanly
  const pcAttempt = await decryptMessageEnvelope({
    senderUid: 'user_bob_002',
    recipientUid: 'user_alice_001',
    ...postRevocationEnvelope,
    myIdentity: pcIdentity,
    senderIdentitySignPub: bobIdentity.identitySignPub,
  });
  assert.notEqual(pcAttempt.plaintext, 'Confidential after PC removal');

  // Rotated Mobile decrypts successfully with verified signature
  const mobileAttempt = await decryptMessageEnvelope({
    senderUid: 'user_bob_002',
    recipientUid: 'user_alice_001',
    ...postRevocationEnvelope,
    myIdentity: rotatedMobile,
    senderIdentitySignPub: bobIdentity.identitySignPub,
  });
  assert.equal(mobileAttempt.plaintext, 'Confidential after PC removal');
  assert.equal(mobileAttempt.verifiedSignature, true);
});

test('security: a different authenticated account cannot reject a scanned pairing', async () => {
  const srv = await startTestServer();
  try {
    const { created } = await createPcQr(srv.baseUrl, 'Protected workstation');
    const inspect = await fetch(
      `${srv.baseUrl}/api/pairing/inspect?pid=${created.pairingId}&ch=${encodeURIComponent(created.challenge)}`,
      { headers: { Authorization: 'Bearer valid-mobile-token-alice' } }
    );
    assert.equal(inspect.status, 200);

    const reject = await fetch(`${srv.baseUrl}/api/pairing/reject`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-mobile-token-bob',
      },
      body: JSON.stringify({ pairingId: created.pairingId, challenge: created.challenge }),
    });
    assert.equal(reject.status, 403);
  } finally {
    await srv.close();
  }
});

test('security: an authenticated user cannot approve a pairing without first inspecting it', async () => {
  const srv = await startTestServer();
  try {
    const mobileIdentity = await getOrCreateIdentityBundle('user_alice_001');
    const { created, pcIdentity } = await createPcQr(srv.baseUrl, 'Unscanned workstation');
    const wrappedKeyBundle = await wrapDeviceKeyBundleForPc({
      pairingId: created.pairingId,
      pcEcdhPub: pcIdentity.ecdhPub,
      mobileIdentity,
      material: { syncSessionSeed: 'test-seed', linkedAt: Date.now(), mobileFingerprint: mobileIdentity.keyFingerprint },
    });
    const response = await fetch(`${srv.baseUrl}/api/pairing/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-mobile-token-alice',
      },
      body: JSON.stringify({
        pairingId: created.pairingId,
        challenge: created.challenge,
        wrappedKeyBundle,
        mobileEcdhPub: mobileIdentity.ecdhPub,
        mobileSignPub: mobileIdentity.identitySignPub,
      }),
    });
    assert.equal(response.status, 403);
  } finally {
    await srv.close();
  }
});

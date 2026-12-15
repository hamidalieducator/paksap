/**
 * Paksap Firestore Security Rules Verification Matrix (Phase 0 TDD Spec)
 * Documents the 12 adversarial payloads that firestore.rules must reject.
 */
export interface DirtyDozenCase {
  id: number;
  name: string;
  collectionPath: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  actorUid: string;
  payload?: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Identity Spoofing on Profile',
    collectionPath: 'users/victimUid',
    operation: 'create',
    actorUid: 'attackerUid',
    payload: { uid: 'victimUid', displayName: 'Spoof' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Shadow Field Injection on Profile',
    collectionPath: 'users/attackerUid',
    operation: 'create',
    actorUid: 'attackerUid',
    payload: { uid: 'attackerUid', displayName: 'Attacker', isAdmin: true },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'PII Leakage Read',
    collectionPath: 'users/victimUid/private/settings',
    operation: 'get',
    actorUid: 'attackerUid',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Unbounded Key Poisoning',
    collectionPath: 'users/attackerUid',
    operation: 'update',
    actorUid: 'attackerUid',
    payload: { identityKeyPub: 'A'.repeat(2048) },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Path Variable ID Poisoning',
    collectionPath: 'users/attackerUid/contacts/invalid$id!',
    operation: 'create',
    actorUid: 'attackerUid',
    payload: { ownerId: 'attackerUid', contactUid: 'bobUid' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Client Timestamp Forgery',
    collectionPath: 'users/attackerUid/calls/call1',
    operation: 'create',
    actorUid: 'attackerUid',
    payload: { ownerId: 'attackerUid', createdAt: '1999-01-01T00:00:00Z' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Blocked User Message Injection',
    collectionPath: 'conversations/attackerUid_victimUid/messages/m1',
    operation: 'create',
    actorUid: 'attackerUid',
    payload: { senderUid: 'attackerUid', recipientUid: 'victimUid', ciphertext: 'abcd', status: 'sent' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Non-Participant Conversation Read',
    collectionPath: 'conversations/aliceUid_bobUid/messages/m1',
    operation: 'get',
    actorUid: 'malloryUid',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Message Ciphertext Tampering',
    collectionPath: 'conversations/aliceUid_bobUid/messages/m1',
    operation: 'update',
    actorUid: 'bobUid',
    payload: { ciphertext: 'tampered_cipher', status: 'read' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Message Sender Tampering',
    collectionPath: 'conversations/aliceUid_bobUid/messages/m1',
    operation: 'update',
    actorUid: 'bobUid',
    payload: { senderUid: 'bobUid', status: 'read' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Directory Hijack',
    collectionPath: 'directory/PK-ALICE1',
    operation: 'update',
    actorUid: 'attackerUid',
    payload: { code: 'PK-ALICE1', uid: 'attackerUid' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Blanket List Query Scraping',
    collectionPath: 'users',
    operation: 'list',
    actorUid: 'attackerUid',
    expectedResult: 'PERMISSION_DENIED',
  },
];

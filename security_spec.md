# Paksap Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Identity Integrity**: Every user-owned document (`users/{userId}`, `contacts`, `blocked`, `calls`, `private`) strictly enforces `uid == request.auth.uid` / `ownerId == request.auth.uid`.
2. **PII Isolation**: Email addresses, PIN hashes, and private security settings are isolated to `users/{userId}/private/{docId}`, readable and writable exclusively by `userId`.
3. **Zero-Knowledge Messaging**: Plaintext messages are never permitted in `conversations/{convId}/messages/{msgId}`; only bounded encrypted ciphertext envelopes with `senderUid == request.auth.uid` are accepted on create.
4. **WhatsApp Blocking Enforcement**: If `recipientUid` has blocked `senderUid` (`exists(/databases/$(database)/documents/users/$(recipientUid)/blocked/$(request.auth.uid))`), or `senderUid` has blocked `recipientUid`, creating a message in `conversations/{convId}/messages/{msgId}` is rejected.
5. **Participant Master Gate**: Reading or writing `conversations/{convId}/messages/{msgId}` requires fetching the parent `conversations/{convId}` document and confirming `request.auth.uid` is `participantA` or `participantB`.
6. **Temporal & Immutable Field Integrity**: `createdAt` must equal `request.time` on creation and remain immutable on update; `updatedAt` must equal `request.time`; `senderUid`, `recipientUid`, `participantA`, `participantB`, and `ownerId` are immutable after creation.

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. **Identity Spoofing on Profile**: Create `/users/victimUid` as `attackerUid` with `uid: "victimUid"`.
2. **Shadow Field Injection on Profile**: Create `/users/attackerUid` with an extra undeclared field `isAdmin: true`.
3. **PII Leakage Read**: Read `/users/victimUid/private/settings` as `attackerUid`.
4. **Unbounded Key Poisoning**: Update `/users/attackerUid` with a 10KB `identityKeyPub` string exceeding `maxLength: 512`.
5. **Path Variable ID Poisoning**: Create `/users/attackerUid/contacts/invalid$id!with*spaces` bypassing `^[a-zA-Z0-9_\-]+$`.
6. **Client Timestamp Forgery**: Create `/users/attackerUid/calls/call1` with backdated `createdAt` not equal to `request.time`.
7. **Blocked User Message Injection**: Create `/conversations/victim_attacker/messages/m1` as `attackerUid` while `/users/victimUid/blocked/attackerUid` exists.
8. **Non-Participant Conversation Read**: Read `/conversations/alice_bob/messages/m1` as `malloryUid`.
9. **Message Ciphertext Tampering**: Update `/conversations/alice_bob/messages/m1` as `bobUid` modifying `ciphertext` instead of only `status` and `updatedAt`.
10. **Backward Status Downgrade / Sender Tampering**: Update `senderUid` on an existing message envelope.
11. **Directory Hijack**: Overwrite `/directory/PK-ALICE1` belonging to `aliceUid` while signed in as `attackerUid`.
12. **Blanket List Query Scraping**: List `/users` without filtering by `uid == request.auth.uid` or list `/conversations` without participant membership.
13. **Cross-User Device List Read**: Read or list `/users/victimUid/devices` while unauthenticated or signed in as `attackerUid`.
14. **Revoked Device Re-Activation**: Update `/users/aliceUid/devices/pc1` from `status: "revoked"` back to `"active"`, or tamper with `deviceEcdhPub` / `isPrimary`.
15. **Backend Pairing Security**: Pairing tokens are single-use, 90-second TTL, browser-session-bound, rate-limited, verified via Firebase Admin `verifyIdToken`, and never contain credentials or private keys.



## 3. QR pairing implementation status and release gate

The current implementation includes short-lived QR requests, a browser binding token kept outside the QR payload, authenticated mobile inspection, explicit approval, single-use PC session claim, per-device public keys, and linked-device revocation.

The current server-side pairing engine uses in-memory `Map` and `Set` collections. This is suitable only for local development and single-process tests. It is not durable or safe for production or horizontally scaled deployment. Production startup is deliberately blocked until pairing requests, linked devices, sessions, revocations, and single-use claim state are moved to a persistent transactional database and rate limits are shared across instances.

Approval and rejection are bound to the same authenticated Firebase UID that inspected the QR. Direct approval without a prior authenticated scan is rejected. Client-supplied `X-Forwarded-For` is not trusted by the pairing rate limiter.

## 4. Phone verification status

Phone-number authentication and carrier-based silent verification are not implemented in this repository. The current sign-in path is Google Sign-In. Browser applications cannot generally read or prove ownership of a SIM phone number. Silent verification requires a selected carrier/network verification provider and potentially a native mobile client. Firebase Phone Authentication sends an SMS OTP and therefore does not satisfy a no-SMS requirement.

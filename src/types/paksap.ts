export type PrivacyScope = 'everyone' | 'contacts' | 'nobody';
export type CallPrivacyScope = 'everyone' | 'contacts' | 'silence_unknown';

export interface UserPublicProfile {
  uid: string;
  displayName: string;
  paksapCode: string;
  about: string;
  photoUrl: string;
  identityKeyPub: string;
  ecdhKeyPub: string;
  keyFingerprint: string;
  privacyLastSeen: PrivacyScope;
  privacyPhoto: PrivacyScope;
  privacyAbout: PrivacyScope;
  privacyCalls: CallPrivacyScope;
  readReceipts: boolean;
  lastSeenAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface UserPrivateSettings {
  ownerId: string;
  email: string;
  securityNotifications: boolean;
  defaultDisappearingSeconds: number;
  appLockEnabled: boolean;
  appLockPinHash: string;
  twoStepEnabled: boolean;
  twoStepPinHash: string;
}

export interface ContactEntry {
  id: string;
  ownerId: string;
  contactUid: string;
  alias: string;
  paksapCode: string;
  verifiedFingerprint: string;
  isVerified: boolean;
  isMuted: boolean;
  isEchoBot?: boolean;
  photoUrl?: string;
  about?: string;
  ecdhKeyPub?: string;
  identityKeyPub?: string;
  liveKeyFingerprint?: string;
  privacyLastSeen?: PrivacyScope;
  privacyPhoto?: PrivacyScope;
  privacyAbout?: PrivacyScope;
  privacyCalls?: CallPrivacyScope;
  readReceipts?: boolean;
}

export interface BlockedEntry {
  ownerId: string;
  blockedUid: string;
  displayName: string;
  reason: string;
  reported: boolean;
  createdAt?: unknown;
}

export interface CallRecord {
  id: string;
  ownerId: string;
  peerUid: string;
  peerName: string;
  mediaType: 'audio' | 'video';
  direction: 'outgoing' | 'incoming';
  outcome: 'connected' | 'missed' | 'declined' | 'blocked' | 'silenced';
  durationSeconds: number;
  sasCode: string;
  createdAtMs: number;
}

export interface EncryptedMessageEnvelope {
  id: string;
  senderUid: string;
  recipientUid: string;
  ciphertext: string;
  iv: string;
  ephemeralPub: string;
  signature: string;
  ratchetCounter: number;
  msgType: 'text' | 'voice_note' | 'call_event' | 'key_notice';
  status: 'sent' | 'delivered' | 'read';
  expiresAtMs: number;
  createdAtMs: number;
}

export interface DecryptedMessage {
  id: string;
  senderUid: string;
  recipientUid: string;
  plaintext: string;
  msgType: 'text' | 'voice_note' | 'call_event' | 'key_notice';
  status: 'sent' | 'delivered' | 'read';
  verifiedSignature: boolean;
  ratchetCounter: number;
  expiresAtMs: number;
  createdAtMs: number;
}

export interface PresenceState {
  online: boolean;
  lastSeenAt: number | null;
  hidden: boolean;
  typing?: boolean;
}

export type ActiveCallStatus =
  | 'idle'
  | 'calling'
  | 'ringing'
  | 'connecting'
  | 'connected'
  | 'ended';

export interface ActiveCallSession {
  callId: string;
  peerUid: string;
  peerName: string;
  peerPhoto: string;
  peerIdentityPub?: string;
  mediaType: 'audio' | 'video';
  direction: 'outgoing' | 'incoming';
  status: ActiveCallStatus;
  startedAtMs: number | null;
  sasCode: string;
  frameCipherMode: string;
  isMicMuted: boolean;
  isCameraOff: boolean;
  isScreenSharing: boolean;
  isSpeakerMuted: boolean;
  isLoopbackEcho?: boolean;
  incomingOfferSdp?: RTCSessionDescriptionInit;
  incomingEphemeralPub?: string;
  incomingSignature?: string;
}

export const DISAPPEARING_OPTIONS = [
  { label: 'Off', seconds: 0 },
  { label: '24 hours', seconds: 86400 },
  { label: '7 days', seconds: 604800 },
  { label: '90 days', seconds: 7776000 },
] as const;

export type DeviceType = 'mobile' | 'desktop' | 'tablet' | 'web';
export type DeviceStatus = 'active' | 'revoked' | 'expired';

export interface LinkedDeviceInfo {
  deviceId: string;
  ownerId: string;
  deviceName: string;
  deviceType: DeviceType;
  browser: string;
  approxLocation: string;
  deviceEcdhPub: string;
  deviceSignPub: string;
  deviceFingerprint: string;
  status: DeviceStatus;
  isPrimary: boolean;
  isCurrent?: boolean;
  linkedAt: number;
  lastActiveAt: number;
}

export interface PairingInspectPayload {
  pairingId: string;
  challenge: string;
  deviceName: string;
  deviceType: DeviceType;
  browser: string;
  approxLocation: string;
  pcFingerprint: string;
  pcEcdhPub: string;
  pcSignPub: string;
  pcDeviceId: string;
  expiresAt: number;
}

export interface LinkedPcSessionState {
  pcSessionToken: string;
  sessionExpiresAt: number;
  uid: string;
  deviceId: string;
  mobileEcdhPub: string;
  mobileSignPub: string;
  deviceName: string;
  browser: string;
}

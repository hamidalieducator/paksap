
import type {
  PairingRequestRecord,
  LinkedDeviceRecord,
  LinkedSessionRecord,
} from './pairingEngine.ts';

export type StorageResult<T> =
  | { status: 'success'; data: T }
  | {
      status:
        | 'not_found'
        | 'expired'
        | 'consumed'
        | 'invalid_challenge'
        | 'wrong_user'
        | 'already_scanned'
        | 'revoked'
        | 'inactive'
        | 'already_claimed'
        | 'invalid_bind'
        | 'primary_device'
        | 'conflict';
    };

export interface PairingApprovalInput {
  pairingId: string;
  challenge: string;
  uid: string;
  now: number;
  session: LinkedSessionRecord;
  device: LinkedDeviceRecord;
  pcSessionToken: string;
  wrappedKeyBundle: string;
  encryptedSnapshot: string;
  mobileEcdhPub: string;
  mobileSignPub: string;
  mobileProfile?: Record<string, unknown>;
}

export interface PairingStorage {
  checkRateLimit(
    bucketKey: string,
    maxHits: number,
    windowMs: number,
    now: number
  ): Promise<boolean>;

  createPairing(record: PairingRequestRecord): Promise<void>;

  getPairing(pairingId: string): Promise<PairingRequestRecord | null>;

  markPairingScanned(
    pairingId: string,
    challenge: string,
    uid: string,
    now: number
  ): Promise<StorageResult<PairingRequestRecord>>;

  approvePairing(
    input: PairingApprovalInput
  ): Promise<StorageResult<LinkedDeviceRecord>>;

  rejectPairing(
    pairingId: string,
    challenge: string,
    uid: string,
    now: number
  ): Promise<StorageResult<null>>;

  claimPairing(
    pairingId: string,
    browserBindToken: string,
    now: number
  ): Promise<StorageResult<Record<string, unknown>>>;

  validateAndTouchSession(
    sessionId: string,
    expected: {
      uid: string;
      deviceId: string;
      expiresAt: number;
    },
    now: number
  ): Promise<LinkedSessionRecord | null>;

  getSession(sessionId: string): Promise<LinkedSessionRecord | null>;

  listUserDevices(
    uid: string,
    now: number
  ): Promise<LinkedDeviceRecord[]>;

  getDevice(
    uid: string,
    deviceId: string
  ): Promise<LinkedDeviceRecord | null>;

  registerPrimaryDevice(
    device: LinkedDeviceRecord
  ): Promise<void>;

  revokeDevice(
    uid: string,
    deviceId: string,
    now: number
  ): Promise<boolean>;

  isDeviceRevoked(
    uid: string,
    deviceId: string
  ): Promise<boolean>;

  isActiveDevice(
    uid: string,
    deviceId: string
  ): Promise<boolean>;
}

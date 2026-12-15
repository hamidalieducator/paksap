import React, { useState } from 'react';
import {
  Shield,
  Lock,
  Ban,
  KeyRound,
  Copy,
  Check,
  RefreshCw,
  LogOut,
  EyeOff,
  PhoneOff,
  Clock,
} from 'lucide-react';
import {
  BlockedEntry,
  CallPrivacyScope,
  DISAPPEARING_OPTIONS,
  LinkedDeviceInfo,
  PrivacyScope,
  UserPrivateSettings,
  UserPublicProfile,
} from '../types/paksap';
import { hashPin } from '../crypto/paksapCrypto';
import { LinkedDevicesSection } from './LinkedDevicesSection';

interface SettingsViewProps {
  profile: UserPublicProfile;
  privateSettings: UserPrivateSettings;
  blockedList: BlockedEntry[];
  linkedDevices: LinkedDeviceInfo[];
  isLinkedPcSession: boolean;
  pcSessionExpiresAt?: number | null;
  onOpenLinkScanner: () => void;
  onRevokeDevice: (deviceId: string) => Promise<void>;
  onPcLogout: () => Promise<void>;
  onUpdateProfile: (updates: { displayName: string; about: string }) => Promise<void>;
  onUpdatePrivacy: (updates: {
    privacyLastSeen: PrivacyScope;
    privacyPhoto: PrivacyScope;
    privacyAbout: PrivacyScope;
    privacyCalls: CallPrivacyScope;
    readReceipts: boolean;
  }) => Promise<void>;
  onUpdatePrivateSettings: (updates: Partial<UserPrivateSettings>) => Promise<void>;
  onUnblockUser: (blockedUid: string) => Promise<void>;
  onRotateIdentityKeys: () => Promise<void>;
  onLockNow: () => void;
  onSignOut: () => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  profile,
  privateSettings,
  blockedList,
  linkedDevices,
  isLinkedPcSession,
  pcSessionExpiresAt,
  onOpenLinkScanner,
  onRevokeDevice,
  onPcLogout,
  onUpdateProfile,
  onUpdatePrivacy,
  onUpdatePrivateSettings,
  onUnblockUser,
  onRotateIdentityKeys,
  onLockNow,
  onSignOut,
}) => {
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [about, setAbout] = useState(profile.about);
  const [savingProfile, setSavingProfile] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const [newLockPin, setNewLockPin] = useState('');
  const [newTwoStepPin, setNewTwoStepPin] = useState('');
  const [rotatingKeys, setRotatingKeys] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) return;
    setSavingProfile(true);
    try {
      await onUpdateProfile({
        displayName: displayName.trim().slice(0, 64),
        about: about.trim().slice(0, 160),
      });
      setStatusMessage('Profile updated.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(profile.paksapCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSetAppLockPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newLockPin.trim().length < 4) return;
    const hashed = await hashPin(newLockPin.trim(), profile.uid);
    await onUpdatePrivateSettings({
      appLockEnabled: true,
      appLockPinHash: hashed,
    });
    setNewLockPin('');
    setStatusMessage('App Screen Lock PIN enabled.');
  };

  const handleDisableAppLock = async () => {
    await onUpdatePrivateSettings({
      appLockEnabled: false,
      appLockPinHash: '',
    });
    setStatusMessage('App Screen Lock disabled.');
  };

  const handleSetTwoStepPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newTwoStepPin.trim().length < 6) return;
    const hashed = await hashPin(newTwoStepPin.trim(), `${profile.uid}-2sv`);
    await onUpdatePrivateSettings({
      twoStepEnabled: true,
      twoStepPinHash: hashed,
    });
    setNewTwoStepPin('');
    setStatusMessage('Two-step verification PIN saved.');
  };

  const handleRotateKeys = async () => {
    setRotatingKeys(true);
    try {
      await onRotateIdentityKeys();
      setStatusMessage('Device identity keypair rotated and published.');
    } finally {
      setRotatingKeys(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#0B141A] p-6 lg:p-10">
      <div className="max-w-3xl mx-auto space-y-8">
        <div className="flex items-center justify-between border-b border-[#2A3942] pb-5">
          <div>
            <h1 className="text-2xl font-bold text-[#E9EDEF]">Privacy, Encryption & Account</h1>
            <p className="text-sm text-[#8696A0] mt-1">
              Manage your Paksap identity keys, WhatsApp-style privacy rules, and blocked peers.
            </p>
          </div>
          <button
            onClick={() => void onSignOut()}
            className="inline-flex items-center gap-2 px-4 py-2 bg-[#202C33] border border-[#2A3942] text-[#E9EDEF] text-xs font-semibold rounded-lg hover:bg-[#2A3942] transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            {isLinkedPcSession ? 'Log Out PC' : 'Sign Out'}
          </button>
        </div>

        {statusMessage && (
          <div className="px-4 py-2.5 bg-[#00A884]/15 border border-[#00A884]/40 rounded-lg text-xs text-[#00A884] font-medium">
            {statusMessage}
          </div>
        )}

        {/* Section 1: Identity & Paksap Code */}
        <section className="bg-[#111B21] border border-[#2A3942] rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-full bg-[#202C33] overflow-hidden flex items-center justify-center text-lg font-semibold text-[#E9EDEF]">
                {profile.photoUrl ? (
                  <img
                    src={profile.photoUrl}
                    alt={profile.displayName}
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  profile.displayName.slice(0, 1).toUpperCase()
                )}
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#E9EDEF]">{profile.displayName}</h2>
                <div className="flex items-center gap-2 text-xs text-[#8696A0]">
                  <span className="font-mono text-[#00A884]">{profile.paksapCode}</span>
                  <span aria-hidden="true">·</span>
                  <span className="truncate max-w-[220px]">{privateSettings.email}</span>
                </div>
              </div>
            </div>

            <button
              onClick={() => void handleCopyCode()}
              className="inline-flex items-center gap-2 px-3.5 py-2 bg-[#202C33] border border-[#2A3942] text-xs font-medium text-[#E9EDEF] rounded-lg hover:bg-[#2A3942] transition-colors whitespace-nowrap"
            >
              {copiedCode ? <Check className="w-3.5 h-3.5 text-[#00A884]" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedCode ? 'Copied Code' : 'Copy Paksap Code'}
            </button>
          </div>

          <form onSubmit={handleSaveProfile} className="grid sm:grid-cols-2 gap-4 pt-2 border-t border-[#2A3942]">
            <div>
              <label className="block text-xs text-[#8696A0] mb-1">Display Name</label>
              <input
                type="text"
                maxLength={64}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full px-3.5 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#8696A0] mb-1">About</label>
              <input
                type="text"
                maxLength={160}
                value={about}
                onChange={(e) => setAbout(e.target.value)}
                className="w-full px-3.5 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              />
            </div>
            <div className="sm:col-span-2 flex justify-end">
              <button
                type="submit"
                disabled={savingProfile}
                className="px-4 py-2 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C] transition-colors"
              >
                {savingProfile ? 'Saving...' : 'Save Profile'}
              </button>
            </div>
          </form>
        </section>

        {/* Section 2: Linked Devices & QR Login */}
        <LinkedDevicesSection
          devices={linkedDevices}
          isLinkedPcSession={isLinkedPcSession}
          pcSessionExpiresAt={pcSessionExpiresAt}
          onOpenScanner={onOpenLinkScanner}
          onRevokeDevice={onRevokeDevice}
          onPcLogout={onPcLogout}
        />

        {/* Section 3: WhatsApp Privacy Rules */}
        <section className="bg-[#111B21] border border-[#2A3942] rounded-xl p-6 space-y-5">
          <div className="flex items-center gap-2.5">
            <EyeOff className="w-4 h-4 text-[#00A884]" />
            <h2 className="text-base font-semibold text-[#E9EDEF]">Privacy Rules</h2>
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-[#8696A0] mb-1.5">Last Seen & Online</label>
              <select
                value={profile.privacyLastSeen}
                onChange={(e) =>
                  void onUpdatePrivacy({
                    privacyLastSeen: e.target.value as PrivacyScope,
                    privacyPhoto: profile.privacyPhoto,
                    privacyAbout: profile.privacyAbout,
                    privacyCalls: profile.privacyCalls,
                    readReceipts: profile.readReceipts,
                  })
                }
                className="w-full px-3 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              >
                <option value="everyone">Everyone</option>
                <option value="contacts">My Contacts</option>
                <option value="nobody">Nobody</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-[#8696A0] mb-1.5">Profile Photo</label>
              <select
                value={profile.privacyPhoto}
                onChange={(e) =>
                  void onUpdatePrivacy({
                    privacyLastSeen: profile.privacyLastSeen,
                    privacyPhoto: e.target.value as PrivacyScope,
                    privacyAbout: profile.privacyAbout,
                    privacyCalls: profile.privacyCalls,
                    readReceipts: profile.readReceipts,
                  })
                }
                className="w-full px-3 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              >
                <option value="everyone">Everyone</option>
                <option value="contacts">My Contacts</option>
                <option value="nobody">Nobody</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-[#8696A0] mb-1.5">About Bio</label>
              <select
                value={profile.privacyAbout}
                onChange={(e) =>
                  void onUpdatePrivacy({
                    privacyLastSeen: profile.privacyLastSeen,
                    privacyPhoto: profile.privacyPhoto,
                    privacyAbout: e.target.value as PrivacyScope,
                    privacyCalls: profile.privacyCalls,
                    readReceipts: profile.readReceipts,
                  })
                }
                className="w-full px-3 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              >
                <option value="everyone">Everyone</option>
                <option value="contacts">My Contacts</option>
                <option value="nobody">Nobody</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-[#8696A0] mb-1.5">Voice & Video Calls</label>
              <select
                value={profile.privacyCalls}
                onChange={(e) =>
                  void onUpdatePrivacy({
                    privacyLastSeen: profile.privacyLastSeen,
                    privacyPhoto: profile.privacyPhoto,
                    privacyAbout: profile.privacyAbout,
                    privacyCalls: e.target.value as CallPrivacyScope,
                    readReceipts: profile.readReceipts,
                  })
                }
                className="w-full px-3 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              >
                <option value="everyone">Everyone</option>
                <option value="contacts">My Contacts Only</option>
                <option value="silence_unknown">Silence Unknown Callers</option>
              </select>
            </div>
          </div>

          <div className="pt-3 border-t border-[#2A3942] space-y-4">
            <label className="flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-[#E9EDEF]">Read Receipts</p>
                <p className="text-xs text-[#8696A0]">
                  If turned off, you will not send or receive blue double-check read receipts.
                </p>
              </div>
              <input
                type="checkbox"
                checked={profile.readReceipts}
                onChange={(e) =>
                  void onUpdatePrivacy({
                    privacyLastSeen: profile.privacyLastSeen,
                    privacyPhoto: profile.privacyPhoto,
                    privacyAbout: profile.privacyAbout,
                    privacyCalls: profile.privacyCalls,
                    readReceipts: e.target.checked,
                  })
                }
                className="w-4 h-4 accent-[#00A884]"
              />
            </label>

            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#8696A0]" />
                <div>
                  <p className="text-sm font-medium text-[#E9EDEF]">Default Disappearing Messages</p>
                  <p className="text-xs text-[#8696A0]">
                    Auto-expire encrypted messages in new chats after the selected timer.
                  </p>
                </div>
              </div>
              <select
                value={privateSettings.defaultDisappearingSeconds}
                onChange={(e) =>
                  void onUpdatePrivateSettings({
                    defaultDisappearingSeconds: Number(e.target.value),
                  })
                }
                className="px-3 py-1.5 bg-[#202C33] border border-[#2A3942] rounded-lg text-xs text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              >
                {DISAPPEARING_OPTIONS.map((opt) => (
                  <option key={opt.seconds} value={opt.seconds}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>

        {/* Section 3: Cryptographic Keys & App Lock */}
        <section className="bg-[#111B21] border border-[#2A3942] rounded-xl p-6 space-y-5">
          <div className="flex items-center gap-2.5">
            <Shield className="w-4 h-4 text-[#00A884]" />
            <h2 className="text-base font-semibold text-[#E9EDEF]">Encryption & Device Security</h2>
          </div>

          <div className="bg-[#0B141A] border border-[#2A3942] rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-xs text-[#8696A0]">Current Device Identity Key Fingerprint</p>
              <p className="font-mono text-xs text-[#E9EDEF] tracking-wider">
                {profile.keyFingerprint}
              </p>
            </div>
            <button
              onClick={() => void handleRotateKeys()}
              disabled={rotatingKeys}
              className="inline-flex items-center gap-2 px-3.5 py-2 bg-[#202C33] border border-[#2A3942] text-xs font-medium text-[#E9EDEF] rounded-lg hover:bg-[#2A3942] transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${rotatingKeys ? 'animate-spin' : ''}`} />
              Rotate Identity Keys
            </button>
          </div>

          <label className="flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <p className="text-sm font-medium text-[#E9EDEF]">Show Security Notifications</p>
              <p className="text-xs text-[#8696A0]">
                Get notified inside a chat whenever a contact&apos;s security code changes.
              </p>
            </div>
            <input
              type="checkbox"
              checked={privateSettings.securityNotifications}
              onChange={(e) =>
                void onUpdatePrivateSettings({ securityNotifications: e.target.checked })
              }
              className="w-4 h-4 accent-[#00A884]"
            />
          </label>

          {/* App Lock PIN */}
          <div className="pt-4 border-t border-[#2A3942] space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-[#8696A0]" />
                <div>
                  <p className="text-sm font-medium text-[#E9EDEF]">App Screen Lock</p>
                  <p className="text-xs text-[#8696A0]">
                    {privateSettings.appLockEnabled
                      ? 'Enabled — require PIN to unlock Paksap.'
                      : 'Set a local PIN hashed with PBKDF2-SHA256.'}
                  </p>
                </div>
              </div>
              {privateSettings.appLockEnabled && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={onLockNow}
                    className="px-3 py-1.5 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C]"
                  >
                    Lock Now
                  </button>
                  <button
                    onClick={() => void handleDisableAppLock()}
                    className="px-3 py-1.5 bg-[#202C33] text-[#EA4335] text-xs font-semibold rounded-lg hover:bg-[#2A3942]"
                  >
                    Disable
                  </button>
                </div>
              )}
            </div>

            {!privateSettings.appLockEnabled && (
              <form onSubmit={handleSetAppLockPin} className="flex items-center gap-3">
                <input
                  type="password"
                  inputMode="numeric"
                  minLength={4}
                  maxLength={12}
                  value={newLockPin}
                  onChange={(e) => setNewLockPin(e.target.value)}
                  placeholder="Enter 4–12 digit Screen Lock PIN"
                  className="flex-1 px-3.5 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm font-mono text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:border-[#00A884]"
                />
                <button
                  type="submit"
                  disabled={newLockPin.trim().length < 4}
                  className="px-4 py-2 bg-[#202C33] border border-[#2A3942] text-xs font-semibold text-[#E9EDEF] rounded-lg hover:bg-[#2A3942] disabled:opacity-40 whitespace-nowrap"
                >
                  Enable Lock
                </button>
              </form>
            )}
          </div>

          {/* Two-Step Verification */}
          <div className="pt-4 border-t border-[#2A3942] space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#8696A0]" />
                <div>
                  <p className="text-sm font-medium text-[#E9EDEF]">Two-Step Verification</p>
                  <p className="text-xs text-[#8696A0]">
                    {privateSettings.twoStepEnabled
                      ? 'Active — 6-digit registration PIN configured.'
                      : 'Add an extra 6-digit registration PIN for account protection.'}
                  </p>
                </div>
              </div>
              {privateSettings.twoStepEnabled && (
                <button
                  onClick={() =>
                    void onUpdatePrivateSettings({ twoStepEnabled: false, twoStepPinHash: '' })
                  }
                  className="px-3 py-1.5 bg-[#202C33] text-[#EA4335] text-xs font-semibold rounded-lg hover:bg-[#2A3942]"
                >
                  Turn Off
                </button>
              )}
            </div>

            {!privateSettings.twoStepEnabled && (
              <form onSubmit={handleSetTwoStepPin} className="flex items-center gap-3">
                <input
                  type="password"
                  inputMode="numeric"
                  minLength={6}
                  maxLength={6}
                  value={newTwoStepPin}
                  onChange={(e) => setNewTwoStepPin(e.target.value)}
                  placeholder="Enter 6-digit PIN"
                  className="flex-1 px-3.5 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm font-mono text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:border-[#00A884]"
                />
                <button
                  type="submit"
                  disabled={newTwoStepPin.trim().length < 6}
                  className="px-4 py-2 bg-[#202C33] border border-[#2A3942] text-xs font-semibold text-[#E9EDEF] rounded-lg hover:bg-[#2A3942] disabled:opacity-40 whitespace-nowrap"
                >
                  Enable 2FA
                </button>
              </form>
            )}
          </div>
        </section>

        {/* Section 4: Blocked Contacts */}
        <section className="bg-[#111B21] border border-[#2A3942] rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <Ban className="w-4 h-4 text-[#EA4335]" />
              <h2 className="text-base font-semibold text-[#E9EDEF]">Blocked Contacts</h2>
            </div>
            <span className="text-xs text-[#8696A0] font-mono tabular-nums">
              {blockedList.length} blocked
            </span>
          </div>

          {blockedList.length === 0 ? (
            <div className="py-6 text-center text-xs text-[#8696A0] border border-dashed border-[#2A3942] rounded-lg">
              No blocked contacts. Blocking a user prevents all calls, messages, and status visibility.
            </div>
          ) : (
            <div className="divide-y divide-[#2A3942]">
              {blockedList.map((entry) => (
                <div key={entry.blockedUid} className="py-3 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#E9EDEF] truncate">
                      {entry.displayName}
                    </p>
                    <p className="text-xs text-[#8696A0] truncate">
                      {entry.reported ? 'Reported & Blocked' : 'Blocked'}
                      {entry.reason ? ` · ${entry.reason}` : ''}
                    </p>
                  </div>
                  <button
                    onClick={() => void onUnblockUser(entry.blockedUid)}
                    className="px-3 py-1.5 bg-[#202C33] border border-[#2A3942] text-xs font-medium text-[#E9EDEF] rounded-lg hover:bg-[#2A3942] transition-colors whitespace-nowrap"
                  >
                    Unblock
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-start gap-2.5 pt-2 text-xs text-[#8696A0]">
            <PhoneOff className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Blocked contacts cannot ring your device or deliver encrypted envelopes. Unblocking does
              not restore messages sent while blocked.
            </span>
          </div>
        </section>
      </div>
    </div>
  );
};

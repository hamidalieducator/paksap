import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  MessageSquare,
  PhoneCall,
  Users,
  Ban,
  Settings,
  Lock,
  Video,
  Info,
  Search,
  UserPlus,
  Send,
  Check,
  CheckCheck,
  ShieldCheck,
  ArrowLeft,
  Copy,
  Link2,
  PhoneIncoming,
  PhoneOutgoing,
  PhoneMissed,
  ShieldAlert,
} from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
const AuthGate = lazy(() => import('./components/AuthGate').then(module => ({ default: module.AuthGate })));
const AppLockScreen = lazy(() => import('./components/AppLockScreen').then(module => ({ default: module.AppLockScreen })));
const CallOverlay = lazy(() => import('./components/CallOverlay').then(module => ({ default: module.CallOverlay })));
const SafetyCodeModal = lazy(() => import('./components/SafetyCodeModal').then(module => ({ default: module.SafetyCodeModal })));
const BlockModal = lazy(() => import('./components/BlockModal').then(module => ({ default: module.BlockModal })));
const AddContactModal = lazy(() => import('./components/AddContactModal').then(module => ({ default: module.AddContactModal })));
const ContactInfoDrawer = lazy(() => import('./components/ContactInfoDrawer').then(module => ({ default: module.ContactInfoDrawer })));
const SettingsView = lazy(() => import('./components/SettingsView').then(module => ({ default: module.SettingsView })));
const LinkDeviceScannerModal = lazy(() => import('./components/LinkDeviceScannerModal').then(module => ({ default: module.LinkDeviceScannerModal })));
import { usePaksapEngine } from './hooks/usePaksapEngine';
import { applyWhatsAppPrivacyMask, formatLastSeen } from './services/paksapPrivacy';

type NavTab = 'chats' | 'calls' | 'contacts' | 'blocked' | 'settings';

function parseRoomFromHash(): string {
  const hash = window.location.hash || '';
  const match = hash.match(/room=([a-zA-Z0-9_\-]+)/);
  return match ? match[1] : '';
}

function PaksapWorkspace() {
  const engine = usePaksapEngine();

  const [navTab, setNavTab] = useState<NavTab>('chats');
  const [searchQuery, setSearchQuery] = useState('');
  const [composerText, setComposerText] = useState('');
  const [mobileShowChat, setMobileShowChat] = useState(false);

  const [showInfoDrawer, setShowInfoDrawer] = useState(false);
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showLinkScanner, setShowLinkScanner] = useState(false);
  const [blockModalState, setBlockModalState] = useState<{ open: boolean; report: boolean }>({
    open: false,
    report: false,
  });
  const [copiedCode, setCopiedCode] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimeoutRef = useRef<number | null>(null);
  const initialRoomCode = useMemo(() => parseRoomFromHash(), []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [engine.messages.length, engine.activePeerUid]);

  if (!engine.authReady) {
    return (
      <div className="min-h-screen bg-[#0B141A] flex items-center justify-center">
        <div className="w-64 space-y-3">
          <div className="h-3 bg-[#202C33] rounded animate-pulse" />
          <div className="h-3 w-2/3 bg-[#202C33] rounded animate-pulse" />
        </div>
      </div>
    );
  }

  // Unauthenticated state (still supports Direct Room CallOverlay if guest joined)
  if (
    (!engine.firebaseUser && !engine.linkedPcSession) ||
    !engine.profile ||
    !engine.privateSettings ||
    !engine.activeUid
  ) {
    return (
      <>
        <Suspense fallback={<div className="min-h-screen bg-[#0B141A]" />}><AuthGate
          onSignInGoogle={engine.signInWithGoogle}
          onJoinDirectRoom={(roomCode, name, mediaType) =>
            void engine.startDirectRoom(roomCode, mediaType, name)
          }
          onPcPaired={engine.completePcQrLogin}
          initialRoomCode={initialRoomCode}
          authError={engine.authError}
          signingIn={engine.signingIn}
        /></Suspense>
        {engine.activeCall && (
          <Suspense fallback={null}>
            <CallOverlay
          call={engine.activeCall}
          localStream={engine.localStream}
          remoteStream={engine.remoteStream}
          callStats={engine.callStats}
          onAcceptCall={(v) => void engine.acceptIncomingCall(v)}
          onDeclineCall={engine.declineIncomingCall}
          onHangup={engine.hangupCall}
          onToggleMic={engine.toggleMic}
          onToggleCamera={engine.toggleCamera}
          onToggleSpeaker={engine.toggleSpeaker}
          onToggleScreenShare={() => void engine.toggleScreenShare()}
          onUpgradeToVideo={() => void engine.upgradeToVideo()}
        />
          </Suspense>
        )}
      </>
    );
  }

  // App Screen Lock Screen
  if (
    engine.isAppLocked &&
    engine.privateSettings.appLockEnabled &&
    engine.privateSettings.appLockPinHash
  ) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-[#0B141A]" />}><AppLockScreen
        uid={engine.activeUid}
        expectedHash={engine.privateSettings.appLockPinHash}
        onUnlock={() => engine.setIsAppLocked(false)}
        onSignOut={() => void engine.signOut()}
      /></Suspense>
    );
  }

  const activeContact = engine.selectedContact;
  const isBlockedByMe = activeContact ? engine.blockedUidSet.has(activeContact.contactUid) : false;

  const maskedActive = applyWhatsAppPrivacyMask({
    profile: activeContact
      ? {
          uid: activeContact.contactUid,
          displayName: activeContact.alias,
          paksapCode: activeContact.paksapCode,
          about: activeContact.about || '',
          photoUrl: activeContact.photoUrl || '',
          identityKeyPub: activeContact.identityKeyPub || '',
          ecdhKeyPub: activeContact.ecdhKeyPub || '',
          keyFingerprint: activeContact.verifiedFingerprint,
          privacyLastSeen: activeContact.privacyLastSeen || 'everyone',
          privacyPhoto: activeContact.privacyPhoto || 'everyone',
          privacyAbout: activeContact.privacyAbout || 'everyone',
          privacyCalls: activeContact.privacyCalls || 'everyone',
          readReceipts: activeContact.readReceipts ?? true,
        }
      : null,
    isBlocked: isBlockedByMe,
    viewerIsKnownContact: true,
  });

  const activePresence = activeContact ? engine.presenceMap[activeContact.contactUid] : undefined;
  const activeStatusLine = isBlockedByMe
    ? 'Blocked contact'
    : activeContact?.isEchoBot
    ? 'online Â· E2EE WebRTC test line'
    : activePresence?.typing
    ? 'typing...'
    : formatLastSeen(
        activePresence?.lastSeenAt ?? null,
        Boolean(activePresence?.online),
        !maskedActive.canSeeLastSeen || Boolean(activePresence?.hidden)
      );

  const keyChangedWarning = Boolean(
    engine.privateSettings.securityNotifications &&
      activeContact &&
      !activeContact.isEchoBot &&
      activeContact.verifiedFingerprint &&
      activeContact.liveKeyFingerprint &&
      activeContact.verifiedFingerprint !== activeContact.liveKeyFingerprint
  );

  const filteredContacts = engine.contacts.filter(
    (c) =>
      c.alias.toLowerCase().includes(searchQuery.toLowerCase()) ||
      c.paksapCode.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const filteredCalls = engine.callHistory.filter((call) =>
    call.peerName.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!composerText.trim() || isBlockedByMe) return;
    const text = composerText;
    setComposerText('');
    engine.sendTyping(false);
    await engine.sendMessage(text);
  };

  const handleComposerChange = (val: string) => {
    setComposerText(val);
    engine.sendTyping(val.trim().length > 0);
    if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = window.setTimeout(() => {
      engine.sendTyping(false);
    }, 1800);
  };

  const handleCopyMyCode = async () => {
    try {
      await navigator.clipboard.writeText(engine.profile!.paksapCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // Ignore
    }
  };

  const navItems: { id: NavTab; label: string; icon: React.ReactNode }[] = [
    { id: 'chats', label: 'Chats', icon: <MessageSquare className="w-5 h-5" /> },
    { id: 'calls', label: 'Calls', icon: <PhoneCall className="w-5 h-5" /> },
    { id: 'contacts', label: 'Contacts', icon: <Users className="w-5 h-5" /> },
    { id: 'blocked', label: 'Blocked', icon: <Ban className="w-5 h-5" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-5 h-5" /> },
  ];

  return (
    <div className="h-screen w-screen bg-[#0B141A] text-[#E9EDEF] flex flex-col md:flex-row overflow-hidden">
      {/* Desktop Left Navigation Rail */}
      <aside className="hidden md:flex w-[68px] shrink-0 bg-[#202C33] border-r border-[#2A3942] flex-col items-center justify-between py-4">
        <div className="flex flex-col items-center gap-4 w-full">
          <div className="w-10 h-10 rounded-xl bg-[#00A884]/15 flex items-center justify-center text-[#00A884]">
            <ShieldCheck className="w-5 h-5" />
          </div>

          <nav className="flex flex-col items-center gap-2 w-full px-2">
            {navItems.map((item) => {
              const active = navTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    setNavTab(item.id);
                    if (item.id === 'settings') setMobileShowChat(false);
                  }}
                  title={item.label}
                  aria-label={item.label}
                  className={`w-11 h-11 rounded-xl flex items-center justify-center transition-colors relative ${
                    active
                      ? 'bg-[#2A3942] text-[#00A884]'
                      : 'text-[#8696A0] hover:text-[#E9EDEF] hover:bg-[#2A3942]/60'
                  }`}
                >
                  {item.icon}
                  {item.id === 'blocked' && engine.blockedList.length > 0 && (
                    <span className="absolute top-1.5 right-1.5 text-[10px] font-mono text-[#EA4335]">
                      {engine.blockedList.length}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex flex-col items-center gap-3">
          {engine.privateSettings.appLockEnabled && (
            <button
              onClick={() => engine.setIsAppLocked(true)}
              title="Lock Paksap"
              aria-label="Lock Paksap"
              className="w-10 h-10 rounded-xl flex items-center justify-center text-[#8696A0] hover:text-[#E9EDEF] hover:bg-[#2A3942]"
            >
              <Lock className="w-4 h-4" />
            </button>
          )}
          <button
            onClick={() => setNavTab('settings')}
            title={engine.profile.displayName}
            className="w-9 h-9 rounded-full bg-[#111B21] border border-[#2A3942] overflow-hidden flex items-center justify-center text-xs font-semibold text-[#E9EDEF]"
          >
            {engine.profile.photoUrl ? (
              <img
                src={engine.profile.photoUrl}
                alt={engine.profile.displayName}
                className="w-full h-full object-cover"
                referrerPolicy="no-referrer"
              />
            ) : (
              engine.profile.displayName.slice(0, 1).toUpperCase()
            )}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      {navTab === 'settings' ? (
        <Suspense fallback={<div className="flex-1 flex items-center justify-center text-[#AEBAC1]">Loading settings...</div>}>
          <SettingsView
          profile={engine.profile}
          privateSettings={engine.privateSettings}
          blockedList={engine.blockedList}
          linkedDevices={engine.linkedDevices}
          isLinkedPcSession={engine.isLinkedPcSession}
          pcSessionExpiresAt={engine.linkedPcSession?.sessionExpiresAt}
          onOpenLinkScanner={() => setShowLinkScanner(true)}
          onRevokeDevice={engine.revokeLinkedDevice}
          onPcLogout={engine.logoutLinkedPc}
          onUpdateProfile={engine.updateProfileInfo}
          onUpdatePrivacy={engine.updatePrivacy}
          onUpdatePrivateSettings={engine.updatePrivateSettings}
          onUnblockUser={engine.unblockUser}
          onRotateIdentityKeys={engine.rotateMyIdentityKeys}
          onLockNow={() => engine.setIsAppLocked(true)}
          onSignOut={engine.signOut}
          />
        </Suspense>
      ) : (
        <div className="flex-1 flex min-w-0 min-h-0 overflow-hidden">
          {/* Middle Sidebar List */}
          <section
            className={`${
              mobileShowChat ? 'hidden md:flex' : 'flex'
            } w-full md:w-[340px] shrink-0 bg-[#111B21] border-r border-[#2A3942] flex-col min-h-0`}
          >
            <header className="px-4 py-3.5 bg-[#202C33] border-b border-[#2A3942] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-base font-bold text-[#E9EDEF] font-display tracking-tight truncate">
                  {navTab === 'chats'
                    ? 'Paksap'
                    : navTab === 'calls'
                    ? 'Encrypted Calls'
                    : navTab === 'contacts'
                    ? 'Contacts'
                    : 'Blocked Peers'}
                </h1>
                <p className="text-xs font-mono text-[#00A884] truncate">
                  {engine.profile.paksapCode}
                  {engine.isLinkedPcSession ? ' Â· Linked PC' : ''}
                </p>
              </div>

              <button
                onClick={() => setShowAddModal(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C] transition-colors whitespace-nowrap shrink-0"
              >
                <UserPlus className="w-3.5 h-3.5" />
                Connect
              </button>
            </header>

            {/* Search Bar */}
            <div className="p-3 border-b border-[#2A3942]">
              <div className="flex items-center gap-2.5 px-3 py-2 bg-[#202C33] rounded-lg">
                <Search className="w-4 h-4 text-[#8696A0] shrink-0" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search name or Paksap code"
                  className="w-full bg-transparent text-xs text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none"
                />
              </div>
            </div>

            {/* List Body */}
            <div className="flex-1 overflow-y-auto divide-y divide-[#2A3942]/60 pb-16 md:pb-0">
              {navTab === 'chats' &&
                filteredContacts.map((c) => {
                  const isSelected = activeContact?.contactUid === c.contactUid;
                  const blocked = engine.blockedUidSet.has(c.contactUid);
                  const masked = applyWhatsAppPrivacyMask({
                    profile: {
                      uid: c.contactUid,
                      displayName: c.alias,
                      paksapCode: c.paksapCode,
                      about: c.about || '',
                      photoUrl: c.photoUrl || '',
                      identityKeyPub: c.identityKeyPub || '',
                      ecdhKeyPub: c.ecdhKeyPub || '',
                      keyFingerprint: c.verifiedFingerprint,
                      privacyLastSeen: c.privacyLastSeen || 'everyone',
                      privacyPhoto: c.privacyPhoto || 'everyone',
                      privacyAbout: c.privacyAbout || 'everyone',
                      privacyCalls: c.privacyCalls || 'everyone',
                      readReceipts: c.readReceipts ?? true,
                    },
                    isBlocked: blocked,
                    viewerIsKnownContact: true,
                  });

                  return (
                    <button
                      key={c.contactUid}
                      onClick={() => {
                        engine.setActivePeerUid(c.contactUid);
                        setMobileShowChat(true);
                      }}
                      className={`w-full px-4 py-3.5 flex items-center gap-3.5 text-left transition-colors ${
                        isSelected ? 'bg-[#2A3942]/70' : 'hover:bg-[#182229]'
                      }`}
                    >
                      <div className="w-11 h-11 rounded-full bg-[#202C33] border border-[#2A3942] overflow-hidden flex items-center justify-center text-sm font-semibold text-[#E9EDEF] shrink-0">
                        {masked.photoUrl ? (
                          <img
                            src={masked.photoUrl}
                            alt={c.alias}
                            className="w-full h-full object-cover"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          c.alias.slice(0, 1).toUpperCase()
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-medium text-[#E9EDEF] truncate">
                            {c.alias}
                          </span>
                          <span className="text-[11px] font-mono text-[#8696A0] shrink-0">
                            {c.paksapCode}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 text-xs text-[#8696A0] mt-0.5 truncate">
                          {blocked ? (
                            <span className="text-[#EA4335]">Blocked</span>
                          ) : (
                            <>
                              <Lock className="w-3 h-3 text-[#00A884] shrink-0" />
                              <span className="truncate">
                                {c.isEchoBot
                                  ? 'Real WebRTC & AES-256-GCM test line'
                                  : masked.about || 'End-to-end encrypted'}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}

              {navTab === 'calls' && (
                <>
                  {filteredCalls.length === 0 ? (
                    <div className="p-6 text-center space-y-3">
                      <p className="text-xs text-[#8696A0]">
                        No encrypted call history yet. Start a voice or video call with any contact.
                      </p>
                      <button
                        onClick={() => void engine.startCall('video')}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C]"
                      >
                        <Video className="w-3.5 h-3.5" />
                        Test Video Call
                      </button>
                    </div>
                  ) : (
                    filteredCalls.map((call) => {
                      const blocked = engine.blockedUidSet.has(call.peerUid);
                      return (
                        <div
                          key={call.id}
                          className="px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-[#182229]"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-9 h-9 rounded-full bg-[#202C33] flex items-center justify-center shrink-0">
                              {call.outcome === 'missed' ||
                              call.outcome === 'declined' ||
                              call.outcome === 'silenced' ? (
                                <PhoneMissed className="w-4 h-4 text-[#EA4335]" />
                              ) : call.direction === 'incoming' ? (
                                <PhoneIncoming className="w-4 h-4 text-[#00A884]" />
                              ) : (
                                <PhoneOutgoing className="w-4 h-4 text-[#00A884]" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-[#E9EDEF] truncate">
                                {call.peerName}
                              </p>
                              <div className="flex items-center gap-1.5 text-xs text-[#8696A0] tabular-nums">
                                <span>{call.outcome}</span>
                                <span aria-hidden="true">Â·</span>
                                <span>{call.durationSeconds}s</span>
                                {call.sasCode && (
                                  <>
                                    <span aria-hidden="true">Â·</span>
                                    <span className="font-mono">{call.sasCode}</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              disabled={blocked}
                              onClick={() => {
                                engine.setActivePeerUid(call.peerUid);
                                void engine.startCall('audio');
                              }}
                              aria-label={`Voice call ${call.peerName}`}
                              className="p-2 text-[#00A884] hover:bg-[#202C33] rounded-lg disabled:opacity-30"
                            >
                              <PhoneCall className="w-4 h-4" />
                            </button>
                            <button
                              disabled={blocked}
                              onClick={() => {
                                engine.setActivePeerUid(call.peerUid);
                                void engine.startCall('video');
                              }}
                              aria-label={`Video call ${call.peerName}`}
                              className="p-2 text-[#00A884] hover:bg-[#202C33] rounded-lg disabled:opacity-30"
                            >
                              <Video className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </>
              )}

              {navTab === 'contacts' && (
                <div className="p-4 space-y-4">
                  <div className="bg-[#0B141A] border border-[#2A3942] rounded-xl p-4 space-y-2.5">
                    <p className="text-xs text-[#8696A0]">Share your Paksap Code</p>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-sm font-semibold text-[#00A884]">
                        {engine.profile.paksapCode}
                      </span>
                      <button
                        onClick={() => void handleCopyMyCode()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#202C33] rounded-md text-xs text-[#E9EDEF] hover:bg-[#2A3942]"
                      >
                        {copiedCode ? (
                          <Check className="w-3.5 h-3.5 text-[#00A884]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        {copiedCode ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>

                  <button
                    onClick={() => setShowAddModal(true)}
                    className="w-full py-2.5 px-3 bg-[#202C33] border border-[#2A3942] rounded-lg text-xs font-semibold text-[#E9EDEF] hover:bg-[#2A3942] flex items-center justify-center gap-2"
                  >
                    <Link2 className="w-4 h-4 text-[#00A884]" />
                    Create Encrypted Call Room Link
                  </button>

                  <div className="divide-y divide-[#2A3942]">
                    {filteredContacts.map((c) => (
                      <button
                        key={c.contactUid}
                        onClick={() => {
                          engine.setActivePeerUid(c.contactUid);
                          setNavTab('chats');
                          setMobileShowChat(true);
                        }}
                        className="w-full py-3 flex items-center justify-between text-left hover:bg-[#182229] px-2 rounded-lg"
                      >
                        <div>
                          <p className="text-sm font-medium text-[#E9EDEF]">{c.alias}</p>
                          <p className="text-xs font-mono text-[#8696A0]">{c.paksapCode}</p>
                        </div>
                        {c.isVerified && <ShieldCheck className="w-4 h-4 text-[#00A884]" />}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {navTab === 'blocked' && (
                <div className="p-4 space-y-3">
                  {engine.blockedList.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[#8696A0] border border-dashed border-[#2A3942] rounded-lg">
                      No blocked contacts.
                    </div>
                  ) : (
                    engine.blockedList.map((b) => (
                      <div
                        key={b.blockedUid}
                        className="p-3 bg-[#0B141A] border border-[#2A3942] rounded-lg flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[#E9EDEF] truncate">
                            {b.displayName}
                          </p>
                          <p className="text-xs text-[#8696A0] truncate">
                            {b.reported ? 'Reported & Blocked' : 'Blocked'}
                            {b.reason ? ` Â· ${b.reason}` : ''}
                          </p>
                        </div>
                        <button
                          onClick={() => void engine.unblockUser(b.blockedUid)}
                          className="px-3 py-1.5 bg-[#202C33] text-xs font-medium text-[#E9EDEF] rounded-md hover:bg-[#2A3942] shrink-0"
                        >
                          Unblock
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </section>

          {/* Active Chat & Call Stage */}
          <main
            className={`${
              mobileShowChat ? 'flex' : 'hidden md:flex'
            } flex-1 flex-col min-w-0 min-h-0 bg-[#0B141A] relative`}
          >
            {activeContact ? (
              <>
                {/* Chat Top Bar */}
                <header className="px-4 py-3 bg-[#202C33] border-b border-[#2A3942] flex items-center justify-between gap-4 shrink-0">
                  <div className="flex items-center gap-3 min-w-0">
                    <button
                      onClick={() => setMobileShowChat(false)}
                      aria-label="Back to chats"
                      className="md:hidden p-1.5 text-[#8696A0] hover:text-[#E9EDEF]"
                    >
                      <ArrowLeft className="w-5 h-5" />
                    </button>

                    <button
                      onClick={() => setShowInfoDrawer((prev) => !prev)}
                      className="flex items-center gap-3 min-w-0 text-left"
                    >
                      <div className="w-10 h-10 rounded-full bg-[#111B21] border border-[#2A3942] overflow-hidden flex items-center justify-center text-sm font-semibold text-[#E9EDEF] shrink-0">
                        {maskedActive.photoUrl ? (
                          <img
                            src={maskedActive.photoUrl}
                            alt={activeContact.alias}
                            className="w-full h-full object-cover"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          activeContact.alias.slice(0, 1).toUpperCase()
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h2 className="text-sm font-semibold text-[#E9EDEF] truncate">
                            {activeContact.alias}
                          </h2>
                          {activeContact.isVerified && (
                            <ShieldCheck className="w-3.5 h-3.5 text-[#00A884] shrink-0" />
                          )}
                        </div>
                        <p
                          className={`text-xs truncate ${
                            isBlockedByMe
                              ? 'text-[#EA4335]'
                              : activePresence?.typing
                              ? 'text-[#00A884]'
                              : 'text-[#8696A0]'
                          }`}
                        >
                          {activeStatusLine || activeContact.paksapCode}
                        </p>
                      </div>
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      disabled={isBlockedByMe}
                      onClick={() => void engine.startCall('video')}
                      aria-label="Start encrypted video call"
                      title={isBlockedByMe ? 'Unblock contact to call' : 'Video Call'}
                      className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-[#E9EDEF] hover:bg-[#2A3942] disabled:opacity-30 transition-colors"
                    >
                      <Video className="w-4 h-4 text-[#00A884]" />
                    </button>

                    <button
                      disabled={isBlockedByMe}
                      onClick={() => void engine.startCall('audio')}
                      aria-label="Start encrypted voice call"
                      title={isBlockedByMe ? 'Unblock contact to call' : 'Voice Call'}
                      className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-[#E9EDEF] hover:bg-[#2A3942] disabled:opacity-30 transition-colors"
                    >
                      <PhoneCall className="w-4 h-4 text-[#00A884]" />
                    </button>

                    <button
                      onClick={() => setShowSafetyModal(true)}
                      aria-label="Verify security code"
                      title="Verify Security Code"
                      className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-[#8696A0] hover:text-[#E9EDEF] hover:bg-[#2A3942] transition-colors"
                    >
                      <Lock className="w-4 h-4" />
                    </button>

                    <button
                      onClick={() => setShowInfoDrawer((prev) => !prev)}
                      aria-label="Contact info"
                      title="Contact Info & Blocking"
                      className={`min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg transition-colors ${
                        showInfoDrawer
                          ? 'bg-[#2A3942] text-[#00A884]'
                          : 'text-[#8696A0] hover:text-[#E9EDEF] hover:bg-[#2A3942]'
                      }`}
                    >
                      <Info className="w-4 h-4" />
                    </button>
                  </div>
                </header>

                {/* Encrypted Message Canvas */}
                <div
                  className="flex-1 overflow-y-auto px-4 lg:px-10 py-5 space-y-3 bg-cover bg-center"
                  style={{
                    backgroundImage: `linear-gradient(rgba(11, 20, 26, 0.88), rgba(11, 20, 26, 0.92)), url('/src/assets/images/paksap_chat_wallpaper_1797318816165.jpg')`,
                  }}
                >
                  {/* WhatsApp-Exact E2EE Verification Banner */}
                  <div className="flex justify-center pb-2">
                    <button
                      onClick={() => setShowSafetyModal(true)}
                      className="max-w-lg text-center px-4 py-2.5 bg-[#182229]/95 border border-[#2A3942] rounded-lg text-xs text-[#8696A0] hover:border-[#00A884]/50 transition-colors leading-relaxed"
                    >
                      <Lock className="w-3 h-3 text-[#00A884] inline mr-1.5 -mt-0.5" />
                      Messages and voice/video calls are end-to-end encrypted. No one outside of
                      this chat, not even Paksap, can read or listen to them. Tap to verify your
                      60-digit safety number.
                    </button>
                  </div>

                  {keyChangedWarning && (
                    <div className="flex justify-center">
                      <div className="max-w-md px-4 py-2 bg-[#202C33] border border-[#D97706]/50 rounded-lg text-xs text-[#E9EDEF] flex items-center gap-2">
                        <ShieldAlert className="w-4 h-4 text-[#D97706] shrink-0" />
                        <span>
                          Your security code with {activeContact.alias} changed. Tap lock icon to
                          verify.
                        </span>
                      </div>
                    </div>
                  )}

                  {engine.messages.map((m) => {
                    const isMine = m.senderUid === engine.activeUid;
                    const timeStr = new Date(m.createdAtMs).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    });

                    if (m.msgType === 'key_notice') {
                      return (
                        <div key={m.id} className="flex justify-center py-1">
                          <div className="max-w-lg px-4 py-2 bg-[#182229] border border-[#2A3942] rounded-lg text-xs text-[#8696A0] text-center leading-relaxed">
                            {m.plaintext}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={m.id}
                        className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={`max-w-[78%] sm:max-w-md px-3.5 py-2.5 rounded-xl border ${
                            isMine
                              ? 'bg-[#005C4B] border-[#00A884]/30 text-[#E9EDEF]'
                              : 'bg-[#202C33] border-[#2A3942] text-[#E9EDEF]'
                          }`}
                        >
                          <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">
                            {m.plaintext}
                          </p>
                          <div className="flex items-center justify-end gap-1.5 mt-1 text-[11px] text-[#8696A0] tabular-nums">
                            {m.expiresAtMs > 0 && <span>Â· Ephemeral</span>}
                            <span>{timeStr}</span>
                            {isMine && (
                              <span className="inline-flex items-center">
                                {m.status === 'read' && engine.profile?.readReceipts ? (
                                  <CheckCheck className="w-3.5 h-3.5 text-[#53BDEB]" />
                                ) : m.status === 'delivered' || m.status === 'read' ? (
                                  <CheckCheck className="w-3.5 h-3.5 text-[#8696A0]" />
                                ) : (
                                  <Check className="w-3.5 h-3.5 text-[#8696A0]" />
                                )}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  <div ref={messagesEndRef} />
                </div>

                {/* Composer OR WhatsApp Blocked Contact Banner */}
                {isBlockedByMe ? (
                  <div className="px-4 py-3.5 bg-[#202C33] border-t border-[#2A3942] flex items-center justify-center">
                    <button
                      onClick={() => void engine.unblockUser(activeContact.contactUid)}
                      className="text-xs text-[#8696A0] hover:text-[#E9EDEF] transition-colors"
                    >
                      You blocked this contact.{' '}
                      <span className="text-[#00A884] font-semibold">Tap to unblock.</span>
                    </button>
                  </div>
                ) : (
                  <form
                    onSubmit={handleSend}
                    className="px-4 py-3 bg-[#202C33] border-t border-[#2A3942] flex items-center gap-3 pb-20 md:pb-3"
                  >
                    <input
                      type="text"
                      maxLength={2000}
                      value={composerText}
                      onChange={(e) => handleComposerChange(e.target.value)}
                      placeholder="Write an end-to-end encrypted message..."
                      className="flex-1 px-4 py-2.5 bg-[#2A3942] rounded-lg text-sm text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:ring-1 focus:ring-[#00A884]"
                    />
                    <button
                      type="submit"
                      disabled={!composerText.trim()}
                      aria-label="Send encrypted message"
                      className="min-w-[44px] min-h-[44px] px-4 bg-[#00A884] text-[#0B141A] rounded-lg font-semibold flex items-center justify-center hover:bg-[#06CF9C] disabled:opacity-40 transition-colors"
                    >
                      <Send className="w-4 h-4" />
                    </button>
                  </form>
                )}
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-4">
                <img
                  src="/src/assets/images/paksap_empty_vault_1797318817229.jpg"
                  alt="Paksap encrypted vault"
                  className="w-72 h-40 object-cover rounded-xl border border-[#2A3942]"
                  referrerPolicy="no-referrer"
                />
                <h2 className="text-xl font-semibold text-[#E9EDEF]">Paksap End-to-End Encrypted</h2>
                <p className="text-xs text-[#8696A0] max-w-sm leading-relaxed">
                  Select a conversation or connect via a Paksap Code to start encrypted messaging,
                  voice calls, or HD video calls.
                </p>
              </div>
            )}
          </main>

          {/* Right Slide-Over Contact Info & Blocking Drawer */}
          {activeContact && showInfoDrawer && (
            <Suspense fallback={null}>
              <ContactInfoDrawer
              isOpen={showInfoDrawer}
              onClose={() => setShowInfoDrawer(false)}
              contact={activeContact}
              maskedPhotoUrl={maskedActive.photoUrl}
              maskedAbout={maskedActive.about}
              isBlockedByMe={isBlockedByMe}
              disappearingSeconds={engine.disappearingSeconds}
              onChangeDisappearing={(s) => void engine.updateConversationDisappearing(s)}
              onToggleMute={() => void engine.toggleContactMuted(activeContact)}
              onOpenSafetyCode={() => setShowSafetyModal(true)}
              onStartVoiceCall={() => void engine.startCall('audio')}
              onStartVideoCall={() => void engine.startCall('video')}
              onOpenBlockModal={(report) => setBlockModalState({ open: true, report })}
              onUnblock={() => void engine.unblockUser(activeContact.contactUid)}
              onClearChat={engine.clearCurrentChat}
              />
            </Suspense>
          )}
        </div>
      )}

      {/* Mobile Bottom Tab Navigation (Hidden when inside mobile chat view) */}
      {!mobileShowChat && (
        <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-[#202C33]/95 backdrop-blur-md border-t border-[#2A3942] grid grid-cols-5 h-16">
          {navItems.map((item) => {
            const active = navTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setNavTab(item.id)}
                className={`flex flex-col items-center justify-center gap-1 ${
                  active ? 'text-[#00A884]' : 'text-[#8696A0]'
                }`}
              >
                {item.icon}
                <span className="text-[10px] font-medium">{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* Modals & Live Call Viewport */}
      <Suspense fallback={null}>
        {activeContact && showSafetyModal && (
          <SafetyCodeModal
            isOpen={showSafetyModal}
            onClose={() => setShowSafetyModal(false)}
            peerName={activeContact.alias}
            myUid={engine.activeUid}
            peerUid={activeContact.contactUid}
            safetyNumber={engine.safetyNumber}
            isVerified={activeContact.isVerified}
            onToggleVerified={() => void engine.toggleContactVerified(activeContact)}
          />
        )}

        {activeContact && blockModalState.open && (
          <BlockModal
            isOpen={blockModalState.open}
            onClose={() => setBlockModalState({ open: false, report: false })}
            peerName={activeContact.alias}
            initialReport={blockModalState.report}
            onConfirm={async ({ reason, report }) => {
              await engine.blockUser({
                targetUid: activeContact.contactUid,
                displayName: activeContact.alias,
                reason,
                report,
              });
            }}
          />
        )}

        {showAddModal && (
          <AddContactModal
            isOpen={showAddModal}
            onClose={() => setShowAddModal(false)}
            myPaksapCode={engine.profile.paksapCode}
            onAddByCode={engine.addContactByCode}
            onStartDirectRoom={(roomId, mediaType) =>
              void engine.startDirectRoom(roomId, mediaType)
            }
          />
        )}

        {showLinkScanner && (
          <LinkDeviceScannerModal
            isOpen={showLinkScanner}
            onClose={() => setShowLinkScanner(false)}
            onInspectQr={engine.inspectQrPairing}
            onApprovePairing={engine.approveQrPairing}
            onRejectPairing={engine.rejectQrPairing}
          />
        )}
      </Suspense>

      {engine.activeCall && (
          <Suspense fallback={null}>
            <CallOverlay
        call={engine.activeCall}
        localStream={engine.localStream}
        remoteStream={engine.remoteStream}
        callStats={engine.callStats}
        onAcceptCall={(v) => void engine.acceptIncomingCall(v)}
        onDeclineCall={engine.declineIncomingCall}
        onHangup={engine.hangupCall}
        onToggleMic={engine.toggleMic}
        onToggleCamera={engine.toggleCamera}
        onToggleSpeaker={engine.toggleSpeaker}
        onToggleScreenShare={() => void engine.toggleScreenShare()}
        onUpgradeToVideo={() => void engine.upgradeToVideo()}
      />
          </Suspense>
        )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <PaksapWorkspace />
    </ErrorBoundary>
  );
}

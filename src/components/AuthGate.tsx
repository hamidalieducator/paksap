import React, { useCallback, useEffect, useRef, useState } from 'react';

import {
  Lock,
  Video,
  PhoneCall,
  ShieldCheck,
  ArrowRight,
  KeyRound,
  QrCode,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Smartphone,
  Copy,
  Check,
} from 'lucide-react';
import {
  createEphemeralPcDeviceIdentity,
  detectClientDeviceInfo,
  DeviceIdentityBundle,
} from '../crypto/paksapCrypto';

export interface PcPairedPollPayload {
  pairingId: string;
  pcSessionToken: string;
  sessionExpiresAt: number;
  uid: string;
  deviceId: string;
  wrappedKeyBundle: string;
  encryptedSnapshot: string;
  mobileEcdhPub: string;
  mobileSignPub: string;
  mobileProfile?: Record<string, unknown>;
}

interface AuthGateProps {
  onSignInGoogle: () => Promise<void>;
  onJoinDirectRoom: (roomCode: string, displayName: string, mediaType: 'audio' | 'video') => void;
  onPcPaired: (
    payload: PcPairedPollPayload,
    pcIdentity: DeviceIdentityBundle,
    clientMeta: { deviceName: string; browser: string }
  ) => Promise<void>;
  initialRoomCode?: string;
  authError?: string;
  signingIn?: boolean;
}

type QrPairingStatus = 'loading' | 'pending' | 'scanned' | 'approved' | 'rejected' | 'expired' | 'error';

export const AuthGate: React.FC<AuthGateProps> = ({
  onSignInGoogle,
  onJoinDirectRoom,
  onPcPaired,
  initialRoomCode,
  authError,
  signingIn,
}) => {
  const [rightTab, setRightTab] = useState<'qr' | 'room'>(initialRoomCode ? 'room' : 'qr');
  const [guestName, setGuestName] = useState('');
  const [roomInput, setRoomInput] = useState(initialRoomCode || '');

  // QR Login State (kept strictly in component memory, never persisted to localStorage)
  const [qrStatus, setQrStatus] = useState<QrPairingStatus>('loading');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrPayloadText, setQrPayloadText] = useState('');
  const [qrError, setQrError] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(90);
  const [copiedPayload, setCopiedPayload] = useState(false);

  const pairingSessionRef = useRef<{
    pairingId: string;
    browserBindToken: string;
    expiresAt: number;
    pcIdentity: DeviceIdentityBundle;
    deviceName: string;
    browser: string;
    claimed: boolean;
  } | null>(null);
  const pairingWsRef = useRef<WebSocket | null>(null);

  const initQrPairing = useCallback(async () => {
    if (pairingWsRef.current) {
      pairingWsRef.current.close();
      pairingWsRef.current = null;
    }

    setQrStatus('loading');
    setQrError('');
    setQrDataUrl('');
    setSecondsLeft(90);

    try {
      const pcIdentity = await createEphemeralPcDeviceIdentity();
      const info = detectClientDeviceInfo();

      const resp = await fetch('/api/pairing/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pcDeviceId: pcIdentity.deviceId,
          deviceName: info.deviceName,
          deviceType: info.deviceType,
          browser: info.browser,
          approxLocation: info.approxLocation,
          pcEcdhPub: pcIdentity.ecdhPub,
          pcSignPub: pcIdentity.identitySignPub,
          pcFingerprint: pcIdentity.keyFingerprint,
        }),
      });

      const data = (await resp.json()) as {
        pairingId?: string;
        browserBindToken?: string;
        expiresAt?: number;
        qrPayload?: string;
        error?: string;
      };

      if (!resp.ok || !data.pairingId || !data.browserBindToken || !data.qrPayload || !data.expiresAt) {
        setQrStatus('error');
        setQrError(data.error || 'Could not initialize QR pairing.');
        return;
      }

      const QRCode = (await import('qrcode')).default;
      const dataUrl = await QRCode.toDataURL(data.qrPayload, {
        width: 220,
        margin: 1,
        color: { dark: '#0B141A', light: '#FFFFFF' },
      });

      pairingSessionRef.current = {
        pairingId: data.pairingId,
        browserBindToken: data.browserBindToken,
        expiresAt: data.expiresAt,
        pcIdentity,
        deviceName: info.deviceName,
        browser: info.browser,
        claimed: false,
      };

      setQrPayloadText(data.qrPayload);
      setQrDataUrl(dataUrl);
      setSecondsLeft(Math.max(1, Math.ceil((data.expiresAt - Date.now()) / 1000)));
      setQrStatus('pending');

      // Open WebSocket listener for instant phone scan/approval notifications
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      pairingWsRef.current = ws;

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'pairing:subscribe',
            pairingId: data.pairingId,
            browserBindToken: data.browserBindToken,
          })
        );
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data as string) as { type?: string; pairingId?: string };
          if (msg.pairingId !== data.pairingId) return;
          if (msg.type === 'pairing:scanned') {
            setQrStatus((prev) => (prev === 'pending' ? 'scanned' : prev));
          } else if (msg.type === 'pairing:rejected') {
            setQrStatus('rejected');
          } else if (msg.type === 'pairing:approved') {
            void pollPairingNow();
          }
        } catch {
          // Ignore malformed WS message
        }
      };
    } catch {
      setQrStatus('error');
      setQrError('Network error while generating QR login code.');
    }
  }, []);

  const pollPairingNow = useCallback(async () => {
    const sess = pairingSessionRef.current;
    if (!sess || sess.claimed) return;

    try {
      const resp = await fetch(`/api/pairing/poll?pid=${encodeURIComponent(sess.pairingId)}`, {
        headers: {
          'X-Paksap-Bind': sess.browserBindToken,
        },
      });

      if (resp.status === 410 || resp.status === 404) {
        setQrStatus('expired');
        return;
      }
      if (!resp.ok) return;

      const data = (await resp.json()) as {
        status?: string;
        pcSessionToken?: string;
        sessionExpiresAt?: number;
        uid?: string;
        deviceId?: string;
        wrappedKeyBundle?: string;
        encryptedSnapshot?: string;
        mobileEcdhPub?: string;
        mobileSignPub?: string;
        mobileProfile?: Record<string, unknown>;
      };

      if (data.status === 'expired') {
        setQrStatus('expired');
      } else if (data.status === 'rejected') {
        setQrStatus('rejected');
      } else if (data.status === 'scanned') {
        setQrStatus('scanned');
      } else if (
        data.status === 'approved' &&
        data.pcSessionToken &&
        data.uid &&
        data.deviceId &&
        data.wrappedKeyBundle &&
        data.mobileEcdhPub &&
        data.mobileSignPub
      ) {
        sess.claimed = true;
        setQrStatus('approved');
        if (pairingWsRef.current) {
          pairingWsRef.current.close();
          pairingWsRef.current = null;
        }
        await onPcPaired(
          {
            pairingId: sess.pairingId,
            pcSessionToken: data.pcSessionToken,
            sessionExpiresAt: data.sessionExpiresAt || Date.now() + 3_600_000,
            uid: data.uid,
            deviceId: data.deviceId,
            wrappedKeyBundle: data.wrappedKeyBundle,
            encryptedSnapshot: data.encryptedSnapshot || '',
            mobileEcdhPub: data.mobileEcdhPub,
            mobileSignPub: data.mobileSignPub,
            mobileProfile: data.mobileProfile,
          },
          sess.pcIdentity,
          { deviceName: sess.deviceName, browser: sess.browser }
        );
      }
    } catch {
      // Transient network error: next poll interval recovers cleanly
    }
  }, [onPcPaired]);

  useEffect(() => {
    if (rightTab === 'qr') {
      void initQrPairing();
    }
    return () => {
      if (pairingWsRef.current) {
        pairingWsRef.current.close();
        pairingWsRef.current = null;
      }
    };
  }, [rightTab, initQrPairing]);

  useEffect(() => {
    if (rightTab !== 'qr') return;
    if (qrStatus !== 'pending' && qrStatus !== 'scanned') return;

    const countdownTimer = window.setInterval(() => {
      const sess = pairingSessionRef.current;
      if (!sess) return;
      const remaining = Math.max(0, Math.ceil((sess.expiresAt - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining <= 0) {
        setQrStatus('expired');
      }
    }, 1000);

    const pollTimer = window.setInterval(() => {
      void pollPairingNow();
    }, 2000);

    return () => {
      window.clearInterval(countdownTimer);
      window.clearInterval(pollTimer);
    };
  }, [rightTab, qrStatus, pollPairingNow]);

  const handleRoomJoin = (mediaType: 'audio' | 'video') => {
    const cleanRoom = roomInput.trim().replace(/[^a-zA-Z0-9_\-]/g, '');
    if (!cleanRoom) return;
    onJoinDirectRoom(cleanRoom, guestName.trim() || 'Guest Device', mediaType);
  };

  const handleCopyPayload = async () => {
    if (!qrPayloadText) return;
    try {
      await navigator.clipboard.writeText(qrPayloadText);
      setCopiedPayload(true);
      setTimeout(() => setCopiedPayload(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const formattedCountdown = `${Math.floor(secondsLeft / 60)
    .toString()
    .padStart(2, '0')}:${(secondsLeft % 60).toString().padStart(2, '0')}`;

  return (
    <div className="min-h-screen bg-[#0B141A] text-[#E9EDEF] flex flex-col">
      {/* Top Bar Contract: 3 zones */}
      <header className="flex items-center justify-between gap-8 px-6 lg:px-10 py-4 border-b border-[#2A3942] bg-[#111B21]">
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            className="text-[#00A884]"
          >
            <path
              d="M12 2L4 5.5V11.5C4 16.8 7.4 21.6 12 23C16.6 21.6 20 16.8 20 11.5V5.5L12 2Z"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinejoin="round"
            />
            <path
              d="M9.5 12L11.2 13.7L14.8 10.1"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="text-lg font-bold tracking-tight text-[#E9EDEF] font-display">
            Paksap
          </span>
        </div>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#8696A0]">
          <a href="#crypto" className="hover:text-[#E9EDEF] transition-colors whitespace-nowrap shrink-0">
            Encryption
          </a>
          <a href="#calls" className="hover:text-[#E9EDEF] transition-colors whitespace-nowrap shrink-0">
            Voice & Video
          </a>
          <a href="#privacy" className="hover:text-[#E9EDEF] transition-colors whitespace-nowrap shrink-0">
            Linked Devices
          </a>
        </nav>

        <button
          onClick={() => void onSignInGoogle()}
          disabled={signingIn}
          className="px-4 py-2 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
        >
          {signingIn ? 'Connecting...' : 'Sign In'}
        </button>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-6 py-10 lg:py-14 grid lg:grid-cols-12 gap-10 items-stretch">
        {/* Left Hero Column */}
        <div className="lg:col-span-7 flex flex-col justify-between space-y-8">
          <div className="space-y-5">
            <div className="flex items-center gap-2 text-xs text-[#00A884] font-medium">
              <Lock className="w-3.5 h-3.5" />
              <span>ECDH P-256</span>
              <span aria-hidden="true">Â·</span>
              <span>AES-256-GCM</span>
              <span aria-hidden="true">Â·</span>
              <span>DTLS-SRTP Media</span>
            </div>

            <h1 className="text-3xl lg:text-5xl font-bold tracking-tight text-[#E9EDEF] leading-tight text-balance">
              Private video calls, voice calls, and messaging locked on your device.
            </h1>

            <p className="text-base text-[#8696A0] max-w-xl leading-relaxed">
              Sign in directly on your phone with Google or link any desktop browser securely by
              scanning the QR code from Settings â†’ Linked Devices. Every linked PC receives its own
              independent cryptographic keys.
            </p>

            <div className="flex flex-wrap items-center gap-4 pt-2">
              <button
                onClick={() => void onSignInGoogle()}
                disabled={signingIn}
                className="inline-flex items-center gap-2.5 px-6 py-3 bg-[#00A884] text-[#0B141A] font-semibold text-sm rounded-lg hover:bg-[#06CF9C] disabled:opacity-60 transition-colors whitespace-nowrap"
              >
                <KeyRound className="w-4 h-4" />
                {signingIn ? 'Generating Device Keys...' : 'Continue with Google'}
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

            {authError && (
              <p className="text-xs text-[#EA4335] pt-1">{authError}</p>
            )}
          </div>

          {/* Feature Architecture Strip */}
          <div id="crypto" className="grid sm:grid-cols-3 gap-6 pt-6 border-t border-[#2A3942]">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#E9EDEF]">
                <ShieldCheck className="w-4 h-4 text-[#00A884]" />
                <span>Zero-Knowledge</span>
              </div>
              <p className="text-xs text-[#8696A0] leading-relaxed">
                Private keys never leave your device. QR pairing transfers only wrapped session keys.
              </p>
            </div>
            <div id="calls" className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#E9EDEF]">
                <Video className="w-4 h-4 text-[#00A884]" />
                <span>Encrypted Media</span>
              </div>
              <p className="text-xs text-[#8696A0] leading-relaxed">
                WebRTC DTLS-SRTP paired with ephemeral ECDH call SAS codes and frame ciphers.
              </p>
            </div>
            <div id="privacy" className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#E9EDEF]">
                <Smartphone className="w-4 h-4 text-[#00A884]" />
                <span>Linked Devices</span>
              </div>
              <p className="text-xs text-[#8696A0] leading-relaxed">
                Instant device revocation from your phone terminates PC sessions and rotates keys.
              </p>
            </div>
          </div>
        </div>

        {/* Right Card: Link with Phone (QR) OR Join Encrypted Room */}
        <div className="lg:col-span-5 flex flex-col bg-[#111B21] border border-[#2A3942] rounded-xl overflow-hidden">
          <div className="grid grid-cols-2 border-b border-[#2A3942] bg-[#202C33]">
            <button
              onClick={() => setRightTab('qr')}
              className={`py-3.5 px-4 text-xs font-semibold flex items-center justify-center gap-2 transition-colors border-b-2 ${
                rightTab === 'qr'
                  ? 'border-[#00A884] text-[#E9EDEF] bg-[#111B21]'
                  : 'border-transparent text-[#8696A0] hover:text-[#E9EDEF]'
              }`}
            >
              <QrCode className="w-4 h-4 text-[#00A884]" />
              Link with Phone (QR)
            </button>
            <button
              onClick={() => setRightTab('room')}
              className={`py-3.5 px-4 text-xs font-semibold flex items-center justify-center gap-2 transition-colors border-b-2 ${
                rightTab === 'room'
                  ? 'border-[#00A884] text-[#E9EDEF] bg-[#111B21]'
                  : 'border-transparent text-[#8696A0] hover:text-[#E9EDEF]'
              }`}
            >
              <Video className="w-4 h-4 text-[#00A884]" />
              Direct Room Call
            </button>
          </div>

          {rightTab === 'qr' ? (
            <div className="p-6 flex-1 flex flex-col justify-between space-y-5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-[#E9EDEF]">
                    Log in to Paksap on PC
                  </h2>
                  {(qrStatus === 'pending' || qrStatus === 'scanned') && (
                    <span className="font-mono text-xs text-[#00A884] tabular-nums">
                      Expires {formattedCountdown}
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#8696A0] leading-relaxed">
                  Open Paksap on your phone, go to{' '}
                  <span className="text-[#E9EDEF] font-medium">Settings â†’ Linked Devices â†’ Link a Device</span>,
                  and scan this code.
                </p>
              </div>

              {/* QR Viewport */}
              <div className="flex flex-col items-center justify-center py-2">
                <div className="relative w-56 h-56 bg-white rounded-xl p-3 flex items-center justify-center shadow-lg">
                  {qrStatus === 'loading' && (
                    <div className="w-full h-full bg-slate-100 rounded-lg animate-pulse flex items-center justify-center text-xs text-slate-500">
                      Generating keys...
                    </div>
                  )}

                  {qrDataUrl && (qrStatus === 'pending' || qrStatus === 'scanned') && (
                    <img
                      src={qrDataUrl}
                      alt="Paksap PC Pairing QR Code"
                      className="w-full h-full object-contain"
                    />
                  )}

                  {qrStatus === 'scanned' && (
                    <div className="absolute inset-0 bg-[#0B141A]/80 backdrop-blur-[2px] rounded-xl flex flex-col items-center justify-center p-4 text-center space-y-2">
                      <Smartphone className="w-7 h-7 text-[#00A884] animate-pulse" />
                      <p className="text-xs font-semibold text-[#E9EDEF]">
                        Code scanned on phone
                      </p>
                      <p className="text-[11px] text-[#8696A0]">
                        Tap Approve Login on your phone to continue
                      </p>
                    </div>
                  )}

                  {qrStatus === 'approved' && (
                    <div className="absolute inset-0 bg-[#0B141A]/90 rounded-xl flex flex-col items-center justify-center p-4 text-center space-y-2">
                      <CheckCircle2 className="w-8 h-8 text-[#00A884]" />
                      <p className="text-xs font-semibold text-[#E9EDEF]">
                        Approved! Unlocking workspace...
                      </p>
                    </div>
                  )}

                  {(qrStatus === 'expired' || qrStatus === 'rejected' || qrStatus === 'error') && (
                    <div className="absolute inset-0 bg-[#0B141A]/90 rounded-xl flex flex-col items-center justify-center p-4 text-center space-y-3">
                      {qrStatus === 'rejected' ? (
                        <XCircle className="w-7 h-7 text-[#EA4335]" />
                      ) : (
                        <RefreshCw className="w-7 h-7 text-[#8696A0]" />
                      )}
                      <p className="text-xs font-medium text-[#E9EDEF]">
                        {qrStatus === 'rejected'
                          ? 'Pairing rejected on phone'
                          : qrStatus === 'error'
                          ? qrError || 'Connection error'
                          : 'QR code expired'}
                      </p>
                      <button
                        onClick={() => void initQrPairing()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C]"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Refresh QR Code
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Status Footer & Optional Payload Copy */}
              <div className="space-y-3 pt-2 border-t border-[#2A3942]">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#8696A0]">
                    {qrStatus === 'pending'
                      ? 'Waiting for mobile scan...'
                      : qrStatus === 'scanned'
                      ? 'Waiting for approval on mobile...'
                      : qrStatus === 'approved'
                      ? 'Authenticated via Linked Devices'
                      : qrStatus === 'rejected'
                      ? 'Request declined on mobile'
                      : qrStatus === 'expired'
                      ? 'Code expired after 90 seconds'
                      : 'Preparing secure session'}
                  </span>
                  {qrPayloadText && (qrStatus === 'pending' || qrStatus === 'scanned') && (
                    <button
                      type="button"
                      onClick={() => void handleCopyPayload()}
                      className="inline-flex items-center gap-1 text-[11px] text-[#00A884] hover:underline whitespace-nowrap"
                    >
                      {copiedPayload ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      {copiedPayload ? 'Copied' : 'Copy Code'}
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-[#8696A0] leading-relaxed">
                  End-to-end encrypted Â· No passwords or private keys are embedded in this QR code.
                </p>
              </div>
            </div>
          ) : (
            <div className="p-6 flex-1 flex flex-col justify-between space-y-4">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[#E9EDEF]">Join an Encrypted Room</h2>
                <p className="text-xs text-[#8696A0] leading-relaxed">
                  Have a Paksap room invite code? Enter it below to start an instant end-to-end
                  encrypted voice or video call from any browser.
                </p>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-xs text-[#8696A0] mb-1">Your Display Name</label>
                  <input
                    type="text"
                    maxLength={40}
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    placeholder="e.g., Hamid"
                    className="w-full px-3.5 py-2.5 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:border-[#00A884]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#8696A0] mb-1">Room Code</label>
                  <input
                    type="text"
                    maxLength={32}
                    value={roomInput}
                    onChange={(e) => setRoomInput(e.target.value)}
                    placeholder="e.g., PK-ROOM-7492"
                    className="w-full px-3.5 py-2.5 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm font-mono text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:border-[#00A884]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-1">
                <button
                  onClick={() => handleRoomJoin('audio')}
                  disabled={!roomInput.trim()}
                  className="flex items-center justify-center gap-2 py-2.5 px-3 bg-[#202C33] border border-[#2A3942] text-[#E9EDEF] text-xs font-semibold rounded-lg hover:bg-[#2A3942] disabled:opacity-40 transition-colors whitespace-nowrap"
                >
                  <PhoneCall className="w-3.5 h-3.5 text-[#00A884]" />
                  Voice Call
                </button>
                <button
                  onClick={() => handleRoomJoin('video')}
                  disabled={!roomInput.trim()}
                  className="flex items-center justify-center gap-2 py-2.5 px-3 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C] disabled:opacity-40 transition-colors whitespace-nowrap"
                >
                  <Video className="w-3.5 h-3.5" />
                  Video Call
                </button>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
};

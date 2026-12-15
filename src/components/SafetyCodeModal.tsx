import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Lock, CheckCircle2, ShieldCheck, X } from 'lucide-react';

interface SafetyCodeModalProps {
  isOpen: boolean;
  onClose: () => void;
  peerName: string;
  myUid: string;
  peerUid: string;
  safetyNumber: string;
  isVerified: boolean;
  onToggleVerified: () => void;
}

export const SafetyCodeModal: React.FC<SafetyCodeModalProps> = ({
  isOpen,
  onClose,
  peerName,
  myUid,
  peerUid,
  safetyNumber,
  isVerified,
  onToggleVerified,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');

  useEffect(() => {
    if (!isOpen || !safetyNumber) return;
    const payload = JSON.stringify({
      app: 'paksap-e2ee-v1',
      a: myUid < peerUid ? myUid : peerUid,
      b: myUid < peerUid ? peerUid : myUid,
      safetyNumber,
    });
    QRCode.toDataURL(payload, {
      width: 220,
      margin: 2,
      color: {
        dark: '#0B141A',
        light: '#FFFFFF',
      },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [isOpen, myUid, peerUid, safetyNumber]);

  if (!isOpen) return null;

  const groups = safetyNumber.split(' ');

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#111B21] border border-[#2A3942] rounded-xl overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-5 py-4 bg-[#202C33] border-b border-[#2A3942]">
          <div className="flex items-center gap-2.5">
            <Lock className="w-4 h-4 text-[#00A884]" />
            <h2 className="text-base font-semibold text-[#E9EDEF]">Verify Security Code</h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 text-[#8696A0] hover:text-[#E9EDEF] rounded-lg hover:bg-[#2A3942] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          <div className="flex flex-col items-center">
            <div className="p-3 bg-white rounded-xl">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt="End-to-end encryption verification QR code"
                  className="w-48 h-48 block"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="w-48 h-48 bg-slate-100 flex items-center justify-center text-xs text-slate-600">
                  Generating QR...
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-4 gap-y-2 gap-x-3 bg-[#0B141A] border border-[#2A3942] rounded-lg p-4 text-center">
            {groups.map((grp, idx) => (
              <span
                key={`${grp}-${idx}`}
                className="font-mono text-sm tracking-wider text-[#E9EDEF] tabular-nums"
              >
                {grp}
              </span>
            ))}
          </div>

          <p className="text-xs text-[#8696A0] leading-relaxed">
            To verify that your messages and voice/video calls with{' '}
            <span className="text-[#E9EDEF] font-medium">{peerName}</span> are end-to-end encrypted,
            compare these 60 digits or scan the QR code on their device. Keys are generated using
            ECDH P-256 and signed with ECDSA P-256.
          </p>

          <div className="flex items-center justify-between pt-2 border-t border-[#2A3942]">
            <div className="flex items-center gap-2 text-xs">
              {isVerified ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-[#00A884]" />
                  <span className="text-[#00A884] font-medium">Verified on this device</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4 text-[#8696A0]" />
                  <span className="text-[#8696A0]">Not yet verified</span>
                </>
              )}
            </div>
            <button
              onClick={onToggleVerified}
              className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                isVerified
                  ? 'bg-[#202C33] text-[#E9EDEF] hover:bg-[#2A3942]'
                  : 'bg-[#00A884] text-[#0B141A] hover:bg-[#06CF9C]'
              }`}
            >
              {isVerified ? 'Unmark Verified' : 'Mark as Verified'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Camera,
  CheckCircle2,
  Laptop,
  MapPin,
  ShieldCheck,
  X,
  AlertCircle,
  ClipboardPaste,
} from 'lucide-react';
import { PairingInspectPayload } from '../types/paksap';

interface LinkDeviceScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onInspectQr: (
    pid: string,
    ch: string
  ) => Promise<{ ok: boolean; data?: PairingInspectPayload; error?: string }>;
  onApprovePairing: (
    payload: PairingInspectPayload
  ) => Promise<{ ok: boolean; error?: string }>;
  onRejectPairing: (pid: string, ch: string) => Promise<void>;
}

export const LinkDeviceScannerModal: React.FC<LinkDeviceScannerModalProps> = ({
  isOpen,
  onClose,
  onInspectQr,
  onApprovePairing,
  onRejectPairing,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [step, setStep] = useState<'scanning' | 'confirm' | 'success'>('scanning');
  const [cameraError, setCameraError] = useState('');
  const [manualInput, setManualInput] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [pendingDevice, setPendingDevice] = useState<PairingInspectPayload | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  const handleDecodedQrText = async (rawText: string) => {
    if (inspecting) return;
    let pid = '';
    let ch = '';
    try {
      const parsed = JSON.parse(rawText.trim()) as { app?: string; pid?: string; ch?: string };
      if (parsed.app === 'paksap-link' && parsed.pid && parsed.ch) {
        pid = parsed.pid;
        ch = parsed.ch;
      }
    } catch {
      // Try query string fallback
      const mPid = rawText.match(/pid=([^&]+)/);
      const mCh = rawText.match(/ch=([^&]+)/);
      if (mPid && mCh) {
        pid = decodeURIComponent(mPid[1]);
        ch = decodeURIComponent(mCh[1]);
      }
    }

    if (!pid || !ch) {
      setError('Invalid Paksap QR code format.');
      return;
    }

    setInspecting(true);
    setError('');
    try {
      const res = await onInspectQr(pid, ch);
      if (!res.ok || !res.data) {
        setError(res.error || 'Unable to verify QR pairing request.');
        return;
      }
      stopCamera();
      setPendingDevice(res.data);
      setStep('confirm');
    } finally {
      setInspecting(false);
    }
  };

  useEffect(() => {
    if (!isOpen) {
      stopCamera();
      setStep('scanning');
      setError('');
      setCameraError('');
      setPendingDevice(null);
      setManualInput('');
      return;
    }

    if (step !== 'scanning') return;

    let cancelled = false;
    let rafId = 0;

    const startCameraAndScan = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }

        const scanFrame = () => {
          if (cancelled || step !== 'scanning') return;
          const video = videoRef.current;
          const canvas = canvasRef.current;
          if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const code = jsQR(imgData.data, imgData.width, imgData.height, {
                inversionAttempts: 'dontInvert',
              });
              if (code && code.data) {
                void handleDecodedQrText(code.data);
                return;
              }
            }
          }
          rafId = requestAnimationFrame(scanFrame);
        };
        rafId = requestAnimationFrame(scanFrame);
      } catch {
        setCameraError(
          'Camera permission unavailable or no camera detected. You can paste the PC QR pairing code below.'
        );
      }
    };

    void startCameraAndScan();

    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      stopCamera();
    };
  }, [isOpen, step]);

  if (!isOpen) return null;

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualInput.trim()) return;
    await handleDecodedQrText(manualInput);
  };

  const handleApprove = async () => {
    if (!pendingDevice) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await onApprovePairing(pendingDevice);
      if (!res.ok) {
        setError(res.error || 'Failed to approve device pairing.');
        return;
      }
      setStep('success');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async () => {
    if (!pendingDevice) {
      onClose();
      return;
    }
    setSubmitting(true);
    try {
      await onRejectPairing(pendingDevice.pairingId, pendingDevice.challenge);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#111B21] border border-[#2A3942] rounded-xl overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-5 py-4 bg-[#202C33] border-b border-[#2A3942]">
          <div className="flex items-center gap-2.5">
            <Camera className="w-4 h-4 text-[#00A884]" />
            <h2 className="text-base font-semibold text-[#E9EDEF]">
              {step === 'scanning'
                ? 'Scan PC QR Code'
                : step === 'confirm'
                ? 'Approve PC Login'
                : 'Device Linked'}
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close scanner"
            className="p-1.5 text-[#8696A0] hover:text-[#E9EDEF] rounded-lg hover:bg-[#2A3942]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {step === 'scanning' && (
          <div className="p-5 space-y-4">
            <p className="text-xs text-[#8696A0] leading-relaxed">
              Point your camera at the QR code displayed on the Paksap PC login screen.
            </p>

            <div className="relative aspect-square max-h-64 w-full bg-[#0B141A] border border-[#2A3942] rounded-xl overflow-hidden flex items-center justify-center">
              {!cameraError ? (
                <>
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    className="w-full h-full object-cover"
                  />
                  <canvas ref={canvasRef} className="hidden" />
                  <div className="absolute inset-8 border-2 border-[#00A884]/80 rounded-xl pointer-events-none" />
                </>
              ) : (
                <div className="p-5 text-center space-y-2">
                  <Camera className="w-8 h-8 text-[#8696A0] mx-auto" />
                  <p className="text-xs text-[#8696A0] leading-relaxed">{cameraError}</p>
                </div>
              )}
            </div>

            {error && (
              <div className="flex items-center gap-2 text-xs text-[#EA4335]">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleManualSubmit} className="pt-2 border-t border-[#2A3942] space-y-2">
              <label className="flex items-center gap-1.5 text-xs text-[#8696A0]">
                <ClipboardPaste className="w-3.5 h-3.5" />
                <span>Or paste QR pairing payload</span>
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value)}
                  placeholder='{"v":1,"app":"paksap-link",...}'
                  className="flex-1 px-3 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-xs font-mono text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:border-[#00A884]"
                />
                <button
                  type="submit"
                  disabled={!manualInput.trim() || inspecting}
                  className="px-3.5 py-2 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C] disabled:opacity-40 whitespace-nowrap"
                >
                  {inspecting ? 'Checking...' : 'Verify'}
                </button>
              </div>
            </form>
          </div>
        )}

        {step === 'confirm' && pendingDevice && (
          <div className="p-5 space-y-5">
            <div className="bg-[#0B141A] border border-[#2A3942] rounded-xl p-4 space-y-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-[#202C33] flex items-center justify-center text-[#00A884]">
                  <Laptop className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#E9EDEF] truncate">
                    {pendingDevice.deviceName}
                  </p>
                  <p className="text-xs text-[#8696A0]">{pendingDevice.browser}</p>
                </div>
              </div>

              <div className="pt-3 border-t border-[#2A3942] space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#8696A0] flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5" />
                    Location
                  </span>
                  <span className="text-[#E9EDEF]">{pendingDevice.approxLocation}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#8696A0] flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#00A884]" />
                    PC Key Fingerprint
                  </span>
                  <span className="font-mono text-[#E9EDEF]">
                    {pendingDevice.pcFingerprint.slice(0, 16)}...
                  </span>
                </div>
              </div>
            </div>

            <p className="text-xs text-[#8696A0] leading-relaxed">
              Approving will authorize this PC with its own independent cryptographic identity and
              transfer an end-to-end encrypted session bundle. Only approve if you initiated this
              scan.
            </p>

            {error && (
              <p className="text-xs text-[#EA4335]">{error}</p>
            )}

            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                onClick={() => void handleReject()}
                disabled={submitting}
                className="py-2.5 px-4 bg-[#202C33] border border-[#2A3942] text-xs font-semibold text-[#EA4335] rounded-lg hover:bg-[#2A3942] disabled:opacity-40"
              >
                Reject
              </button>
              <button
                onClick={() => void handleApprove()}
                disabled={submitting}
                className="py-2.5 px-4 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C] disabled:opacity-40"
              >
                {submitting ? 'Encrypting & Linking...' : 'Approve Login'}
              </button>
            </div>
          </div>
        )}

        {step === 'success' && pendingDevice && (
          <div className="p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-[#00A884]/15 text-[#00A884] flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-[#E9EDEF]">
                {pendingDevice.deviceName} linked
              </h3>
              <p className="text-xs text-[#8696A0] leading-relaxed">
                Your PC is now logged into Paksap with independent end-to-end encryption keys. You
                can revoke access anytime from Linked Devices.
              </p>
            </div>
            <button
              onClick={onClose}
              className="w-full py-2.5 px-4 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C]"
            >
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

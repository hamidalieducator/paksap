import React, { useState } from 'react';
import { Laptop, Smartphone, Trash2, QrCode, ShieldCheck, LogOut } from 'lucide-react';
import { LinkedDeviceInfo } from '../types/paksap';

interface LinkedDevicesSectionProps {
  devices: LinkedDeviceInfo[];
  isLinkedPcSession: boolean;
  pcSessionExpiresAt?: number | null;
  onOpenScanner: () => void;
  onRevokeDevice: (deviceId: string) => Promise<void>;
  onPcLogout: () => Promise<void>;
}

export const LinkedDevicesSection: React.FC<LinkedDevicesSectionProps> = ({
  devices,
  isLinkedPcSession,
  pcSessionExpiresAt,
  onOpenScanner,
  onRevokeDevice,
  onPcLogout,
}) => {
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const handleRevoke = async (deviceId: string) => {
    setRevokingId(deviceId);
    try {
      await onRevokeDevice(deviceId);
    } finally {
      setRevokingId(null);
    }
  };

  const formatTime = (ms: number) => {
    if (!ms) return '—';
    return new Date(ms).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <section id="linked-devices" className="bg-[#111B21] border border-[#2A3942] rounded-xl p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Laptop className="w-4 h-4 text-[#00A884]" />
            <h2 className="text-base font-semibold text-[#E9EDEF]">Linked Devices</h2>
          </div>
          <p className="text-xs text-[#8696A0]">
            Use Paksap on desktop browsers with independent end-to-end encrypted device keys.
          </p>
        </div>

        {isLinkedPcSession ? (
          <button
            onClick={() => void onPcLogout()}
            className="inline-flex items-center gap-2 px-4 py-2 bg-[#EA4335] text-white text-xs font-semibold rounded-lg hover:bg-red-600 transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            Log Out This PC
          </button>
        ) : (
          <button
            onClick={onOpenScanner}
            className="inline-flex items-center gap-2 px-4 py-2 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C] transition-colors whitespace-nowrap shrink-0"
          >
            <QrCode className="w-3.5 h-3.5" />
            Link a Device
          </button>
        )}
      </div>

      {isLinkedPcSession && pcSessionExpiresAt && (
        <div className="px-4 py-3 bg-[#0B141A] border border-[#2A3942] rounded-lg flex items-center justify-between gap-4 text-xs">
          <span className="text-[#8696A0]">
            Linked PC Session active · Expires{' '}
            <span className="font-mono tabular-nums text-[#E9EDEF]">
              {formatTime(pcSessionExpiresAt)}
            </span>
          </span>
          <span className="font-mono text-[#00A884]">Independent PC Keys</span>
        </div>
      )}

      {devices.length === 0 ? (
        <div className="py-6 text-center text-xs text-[#8696A0] border border-dashed border-[#2A3942] rounded-lg">
          No linked devices registered yet. Tap Link a Device to scan a PC QR code.
        </div>
      ) : (
        <div className="divide-y divide-[#2A3942]">
          {devices.map((dev) => (
            <div
              key={dev.deviceId}
              className="py-4 flex flex-wrap items-center justify-between gap-4"
            >
              <div className="flex items-start gap-3.5 min-w-0">
                <div className="w-10 h-10 rounded-lg bg-[#202C33] flex items-center justify-center text-[#00A884] shrink-0">
                  {dev.deviceType === 'mobile' ? (
                    <Smartphone className="w-5 h-5" />
                  ) : (
                    <Laptop className="w-5 h-5" />
                  )}
                </div>

                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-[#E9EDEF] truncate">
                      {dev.deviceName}
                    </span>
                    {dev.isCurrent && (
                      <span className="text-xs font-medium text-[#00A884]">
                        · This device
                      </span>
                    )}
                    {dev.isPrimary && (
                      <span className="inline-flex items-center gap-1 text-xs text-[#8696A0]">
                        <ShieldCheck className="w-3.5 h-3.5 text-[#00A884]" />
                        Primary Phone
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#8696A0] tabular-nums">
                    <span className="capitalize">{dev.deviceType}</span>
                    <span aria-hidden="true">·</span>
                    <span>{dev.browser}</span>
                    <span aria-hidden="true">·</span>
                    <span>{dev.approxLocation || 'Browser Session'}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        dev.status === 'active'
                          ? 'text-[#00A884]'
                          : dev.status === 'revoked'
                          ? 'text-[#EA4335]'
                          : 'text-[#D97706]'
                      }
                    >
                      {dev.status}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 text-[11px] text-[#8696A0] tabular-nums">
                    <span>Linked: {formatTime(dev.linkedAt)}</span>
                    <span aria-hidden="true">·</span>
                    <span>Last active: {formatTime(dev.lastActiveAt)}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">
                      Key: {dev.deviceFingerprint.slice(0, 12)}
                    </span>
                  </div>
                </div>
              </div>

              {!dev.isPrimary && dev.status === 'active' && !isLinkedPcSession && (
                <button
                  onClick={() => void handleRevoke(dev.deviceId)}
                  disabled={revokingId === dev.deviceId}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#202C33] border border-[#2A3942] text-xs font-medium text-[#EA4335] rounded-lg hover:bg-[#2A3942] disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {revokingId === dev.deviceId ? 'Removing...' : 'Remove Device'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};

import React, { useState } from 'react';
import { UserPlus, Link2, Copy, Check, Video, PhoneCall, X } from 'lucide-react';

interface AddContactModalProps {
  isOpen: boolean;
  onClose: () => void;
  myPaksapCode: string;
  onAddByCode: (code: string, alias?: string) => Promise<{ ok: boolean; error?: string }>;
  onStartDirectRoom: (roomId: string, mediaType: 'audio' | 'video') => void;
}

export const AddContactModal: React.FC<AddContactModalProps> = ({
  isOpen,
  onClose,
  myPaksapCode,
  onAddByCode,
  onStartDirectRoom,
}) => {
  const [tab, setTab] = useState<'contact' | 'room'>('contact');
  const [code, setCode] = useState('');
  const [alias, setAlias] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [roomCode, setRoomCode] = useState(() => {
    const rand = Math.random().toString(36).substring(2, 8).toUpperCase();
    return `PK-ROOM-${rand}`;
  });
  const [copiedLink, setCopiedLink] = useState(false);

  if (!isOpen) return null;

  const shareUrl = `${window.location.origin}/#room=${roomCode}`;

  const handleSubmitContact = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = code.trim().toUpperCase();
    if (!clean) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await onAddByCode(clean, alias.trim() || undefined);
      if (!res.ok) {
        setError(res.error || 'Could not find a Paksap user with that code.');
      } else {
        setCode('');
        setAlias('');
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyRoomLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#111B21] border border-[#2A3942] rounded-xl overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-5 py-4 bg-[#202C33] border-b border-[#2A3942]">
          <div className="flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-[#00A884]" />
            <h2 className="text-base font-semibold text-[#E9EDEF]">New Encrypted Connection</h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 text-[#8696A0] hover:text-[#E9EDEF] rounded-lg hover:bg-[#2A3942]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Segmented Tab Switch */}
        <div className="px-5 pt-4">
          <div className="grid grid-cols-2 gap-1 p-1 bg-[#0B141A] border border-[#2A3942] rounded-lg">
            <button
              onClick={() => setTab('contact')}
              className={`py-2 text-xs font-semibold rounded-md transition-colors ${
                tab === 'contact'
                  ? 'bg-[#202C33] text-[#E9EDEF]'
                  : 'text-[#8696A0] hover:text-[#E9EDEF]'
              }`}
            >
              Add by Paksap Code
            </button>
            <button
              onClick={() => setTab('room')}
              className={`py-2 text-xs font-semibold rounded-md transition-colors ${
                tab === 'room'
                  ? 'bg-[#202C33] text-[#E9EDEF]'
                  : 'text-[#8696A0] hover:text-[#E9EDEF]'
              }`}
            >
              Encrypted Call Link
            </button>
          </div>
        </div>

        {tab === 'contact' ? (
          <form onSubmit={handleSubmitContact} className="p-5 space-y-4">
            <div className="bg-[#0B141A] border border-[#2A3942] rounded-lg px-3.5 py-2.5 flex items-center justify-between text-xs">
              <span className="text-[#8696A0]">Your Paksap Code</span>
              <span className="font-mono font-semibold text-[#00A884]">{myPaksapCode}</span>
            </div>

            <div>
              <label className="block text-xs text-[#8696A0] mb-1">Contact Paksap Code</label>
              <input
                type="text"
                maxLength={24}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="e.g., PK-4K9A2B"
                className="w-full px-3.5 py-2.5 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm font-mono text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:border-[#00A884]"
              />
            </div>

            <div>
              <label className="block text-xs text-[#8696A0] mb-1">Custom Alias (optional)</label>
              <input
                type="text"
                maxLength={64}
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
                placeholder="e.g., Sara Architect"
                className="w-full px-3.5 py-2.5 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:border-[#00A884]"
              />
            </div>

            {error && <p className="text-xs text-[#EA4335]">{error}</p>}

            <div className="flex justify-end gap-3 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-[#E9EDEF] bg-[#202C33] rounded-lg hover:bg-[#2A3942]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !code.trim()}
                className="px-4 py-2 text-xs font-semibold text-[#0B141A] bg-[#00A884] rounded-lg hover:bg-[#06CF9C] disabled:opacity-40"
              >
                {submitting ? 'Verifying Bundle...' : 'Add Contact'}
              </button>
            </div>
          </form>
        ) : (
          <div className="p-5 space-y-4">
            <p className="text-xs text-[#8696A0] leading-relaxed">
              Share this encrypted room link with another device or second browser window to start a
              direct peer-to-peer WebRTC voice or video call immediately.
            </p>

            <div>
              <label className="block text-xs text-[#8696A0] mb-1">Room Code</label>
              <input
                type="text"
                maxLength={24}
                value={roomCode}
                onChange={(e) => setRoomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9\-]/g, ''))}
                className="w-full px-3.5 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm font-mono text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              />
            </div>

            <div className="flex items-center gap-2 bg-[#0B141A] border border-[#2A3942] rounded-lg p-2.5">
              <Link2 className="w-4 h-4 text-[#00A884] shrink-0" />
              <span className="text-xs font-mono text-[#8696A0] truncate flex-1">{shareUrl}</span>
              <button
                onClick={() => void handleCopyRoomLink()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#202C33] text-[#E9EDEF] text-xs font-medium rounded-md hover:bg-[#2A3942] whitespace-nowrap shrink-0"
              >
                {copiedLink ? <Check className="w-3.5 h-3.5 text-[#00A884]" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedLink ? 'Copied' : 'Copy'}
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                onClick={() => {
                  onClose();
                  onStartDirectRoom(roomCode, 'audio');
                }}
                disabled={!roomCode.trim()}
                className="flex items-center justify-center gap-2 py-2.5 px-3 bg-[#202C33] border border-[#2A3942] text-[#E9EDEF] text-xs font-semibold rounded-lg hover:bg-[#2A3942]"
              >
                <PhoneCall className="w-3.5 h-3.5 text-[#00A884]" />
                Join Voice
              </button>
              <button
                onClick={() => {
                  onClose();
                  onStartDirectRoom(roomCode, 'video');
                }}
                disabled={!roomCode.trim()}
                className="flex items-center justify-center gap-2 py-2.5 px-3 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C]"
              >
                <Video className="w-3.5 h-3.5" />
                Join Video
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

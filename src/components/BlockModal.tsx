import React, { useState } from 'react';
import { Ban, Flag, X } from 'lucide-react';

interface BlockModalProps {
  isOpen: boolean;
  onClose: () => void;
  peerName: string;
  initialReport?: boolean;
  onConfirm: (params: { reason: string; report: boolean }) => Promise<void>;
}

export const BlockModal: React.FC<BlockModalProps> = ({
  isOpen,
  onClose,
  peerName,
  initialReport = false,
  onConfirm,
}) => {
  const [report, setReport] = useState(initialReport);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await onConfirm({ reason: reason.trim(), report });
      setReason('');
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#111B21] border border-[#2A3942] rounded-xl overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-5 py-4 bg-[#202C33] border-b border-[#2A3942]">
          <div className="flex items-center gap-2 text-[#EA4335]">
            {report ? <Flag className="w-4 h-4" /> : <Ban className="w-4 h-4" />}
            <h2 className="text-base font-semibold text-[#E9EDEF]">
              {report ? `Report and block ${peerName}?` : `Block ${peerName}?`}
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 text-[#8696A0] hover:text-[#E9EDEF] rounded-lg hover:bg-[#2A3942]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="text-xs text-[#8696A0] space-y-2 leading-relaxed">
            <p>
              Blocked contacts can no longer call you (voice or video) or send encrypted messages to
              you.
            </p>
            <p>
              Your Last Seen, Online status, Profile Photo, and About updates are automatically hidden
              from them. They will not be notified that you blocked them.
            </p>
          </div>

          <label className="flex items-center gap-2.5 p-3 bg-[#0B141A] border border-[#2A3942] rounded-lg cursor-pointer">
            <input
              type="checkbox"
              checked={report}
              onChange={(e) => setReport(e.target.checked)}
              className="w-4 h-4 accent-[#EA4335]"
            />
            <span className="text-xs text-[#E9EDEF]">
              Report contact & block immediately
            </span>
          </label>

          <div>
            <label className="block text-xs text-[#8696A0] mb-1">Optional reason</label>
            <input
              type="text"
              maxLength={160}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g., Unwanted calls or spam"
              className="w-full px-3.5 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:border-[#00A884]"
            />
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-[#E9EDEF] bg-[#202C33] rounded-lg hover:bg-[#2A3942]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#EA4335] rounded-lg hover:bg-red-600 disabled:opacity-50"
            >
              {submitting ? 'Blocking...' : report ? 'Report & Block' : 'Block'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

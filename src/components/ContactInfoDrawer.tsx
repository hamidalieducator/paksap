import React from 'react';
import {
  X,
  PhoneCall,
  Video,
  Lock,
  BellOff,
  Bell,
  Clock,
  Ban,
  Flag,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { ContactEntry, DISAPPEARING_OPTIONS } from '../types/paksap';

interface ContactInfoDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  contact: ContactEntry;
  maskedPhotoUrl: string;
  maskedAbout: string;
  isBlockedByMe: boolean;
  disappearingSeconds: number;
  onChangeDisappearing: (seconds: number) => void;
  onToggleMute: () => void;
  onOpenSafetyCode: () => void;
  onStartVoiceCall: () => void;
  onStartVideoCall: () => void;
  onOpenBlockModal: (report: boolean) => void;
  onUnblock: () => void;
  onClearChat: () => void;
}

export const ContactInfoDrawer: React.FC<ContactInfoDrawerProps> = ({
  isOpen,
  onClose,
  contact,
  maskedPhotoUrl,
  maskedAbout,
  isBlockedByMe,
  disappearingSeconds,
  onChangeDisappearing,
  onToggleMute,
  onOpenSafetyCode,
  onStartVoiceCall,
  onStartVideoCall,
  onOpenBlockModal,
  onUnblock,
  onClearChat,
}) => {
  if (!isOpen) return null;

  return (
    <aside className="w-full lg:w-[340px] shrink-0 bg-[#111B21] border-l border-[#2A3942] flex flex-col h-full overflow-y-auto">
      <div className="flex items-center gap-3 px-5 py-4 bg-[#202C33] border-b border-[#2A3942]">
        <button
          onClick={onClose}
          aria-label="Close contact info"
          className="p-1.5 text-[#8696A0] hover:text-[#E9EDEF] rounded-lg hover:bg-[#2A3942]"
        >
          <X className="w-4 h-4" />
        </button>
        <h2 className="text-sm font-semibold text-[#E9EDEF]">Contact Info</h2>
      </div>

      {/* Avatar & Quick Call Actions */}
      <div className="p-6 flex flex-col items-center text-center border-b border-[#2A3942] space-y-4">
        <div className="w-24 h-24 rounded-full bg-[#202C33] border border-[#2A3942] overflow-hidden flex items-center justify-center text-2xl font-semibold text-[#E9EDEF]">
          {maskedPhotoUrl ? (
            <img
              src={maskedPhotoUrl}
              alt={contact.alias}
              className="w-full h-full object-cover"
              referrerPolicy="no-referrer"
            />
          ) : (
            contact.alias.slice(0, 1).toUpperCase()
          )}
        </div>

        <div>
          <h3 className="text-lg font-semibold text-[#E9EDEF]">{contact.alias}</h3>
          <p className="text-xs font-mono text-[#8696A0] mt-0.5">{contact.paksapCode}</p>
        </div>

        <div className="grid grid-cols-2 gap-3 w-full pt-1">
          <button
            onClick={onStartVoiceCall}
            disabled={isBlockedByMe}
            className="flex items-center justify-center gap-2 py-2.5 px-3 bg-[#202C33] border border-[#2A3942] rounded-lg text-xs font-semibold text-[#E9EDEF] hover:bg-[#2A3942] disabled:opacity-40 transition-colors"
          >
            <PhoneCall className="w-4 h-4 text-[#00A884]" />
            Voice Call
          </button>
          <button
            onClick={onStartVideoCall}
            disabled={isBlockedByMe}
            className="flex items-center justify-center gap-2 py-2.5 px-3 bg-[#202C33] border border-[#2A3942] rounded-lg text-xs font-semibold text-[#E9EDEF] hover:bg-[#2A3942] disabled:opacity-40 transition-colors"
          >
            <Video className="w-4 h-4 text-[#00A884]" />
            Video Call
          </button>
        </div>
      </div>

      {/* About Section */}
      <div className="px-5 py-4 border-b border-[#2A3942] space-y-1">
        <p className="text-xs text-[#8696A0]">About</p>
        <p className="text-sm text-[#E9EDEF]">
          {isBlockedByMe
            ? 'Hidden while blocked'
            : maskedAbout || 'Available for encrypted Paksap calls'}
        </p>
      </div>

      {/* Encryption & Privacy Controls */}
      <div className="divide-y divide-[#2A3942] border-b border-[#2A3942]">
        <button
          onClick={onOpenSafetyCode}
          className="w-full px-5 py-4 flex items-start gap-3.5 text-left hover:bg-[#182229] transition-colors"
        >
          <Lock className="w-4 h-4 text-[#00A884] shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-[#E9EDEF]">Encryption</span>
              {contact.isVerified && (
                <span className="inline-flex items-center gap-1 text-xs text-[#00A884]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Verified
                </span>
              )}
            </div>
            <p className="text-xs text-[#8696A0] mt-0.5 leading-relaxed">
              Messages and calls are end-to-end encrypted. Tap to verify 60-digit security code.
            </p>
          </div>
        </button>

        <div className="px-5 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <Clock className="w-4 h-4 text-[#8696A0] shrink-0" />
            <div>
              <p className="text-sm font-medium text-[#E9EDEF]">Disappearing messages</p>
              <p className="text-xs text-[#8696A0]">Auto-purge after delivery</p>
            </div>
          </div>
          <select
            value={disappearingSeconds}
            onChange={(e) => onChangeDisappearing(Number(e.target.value))}
            className="px-2.5 py-1.5 bg-[#202C33] border border-[#2A3942] rounded-lg text-xs text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
          >
            {DISAPPEARING_OPTIONS.map((opt) => (
              <option key={opt.seconds} value={opt.seconds}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <button
          onClick={onToggleMute}
          className="w-full px-5 py-4 flex items-center justify-between text-left hover:bg-[#182229] transition-colors"
        >
          <div className="flex items-center gap-3.5">
            {contact.isMuted ? (
              <BellOff className="w-4 h-4 text-[#8696A0]" />
            ) : (
              <Bell className="w-4 h-4 text-[#8696A0]" />
            )}
            <span className="text-sm font-medium text-[#E9EDEF]">Mute notifications</span>
          </div>
          <span className="text-xs text-[#8696A0]">{contact.isMuted ? 'Muted' : 'On'}</span>
        </button>
      </div>

      {/* WhatsApp Blocking & Moderation Actions */}
      <div className="p-3 space-y-1">
        {isBlockedByMe ? (
          <button
            onClick={onUnblock}
            className="w-full px-4 py-3 flex items-center gap-3.5 text-left text-sm font-medium text-[#00A884] rounded-lg hover:bg-[#182229] transition-colors"
          >
            <Ban className="w-4 h-4" />
            Unblock {contact.alias}
          </button>
        ) : (
          <button
            onClick={() => onOpenBlockModal(false)}
            className="w-full px-4 py-3 flex items-center gap-3.5 text-left text-sm font-medium text-[#EA4335] rounded-lg hover:bg-[#182229] transition-colors"
          >
            <Ban className="w-4 h-4" />
            Block {contact.alias}
          </button>
        )}

        <button
          onClick={() => onOpenBlockModal(true)}
          className="w-full px-4 py-3 flex items-center gap-3.5 text-left text-sm font-medium text-[#EA4335] rounded-lg hover:bg-[#182229] transition-colors"
        >
          <Flag className="w-4 h-4" />
          Report {contact.alias}
        </button>

        <button
          onClick={onClearChat}
          className="w-full px-4 py-3 flex items-center gap-3.5 text-left text-sm font-medium text-[#8696A0] rounded-lg hover:bg-[#182229] hover:text-[#E9EDEF] transition-colors"
        >
          <Trash2 className="w-4 h-4" />
          Clear encrypted chat
        </button>
      </div>
    </aside>
  );
};

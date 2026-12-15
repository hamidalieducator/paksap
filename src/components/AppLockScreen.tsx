import React, { useState } from 'react';
import { Lock, ShieldCheck } from 'lucide-react';
import { hashPin } from '../crypto/paksapCrypto';

interface AppLockScreenProps {
  uid: string;
  expectedHash: string;
  onUnlock: () => void;
  onSignOut: () => void;
}

export const AppLockScreen: React.FC<AppLockScreenProps> = ({
  uid,
  expectedHash,
  onUnlock,
  onSignOut,
}) => {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pin.trim()) return;
    setChecking(true);
    setError('');
    try {
      const candidate = await hashPin(pin.trim(), uid);
      if (candidate === expectedHash) {
        setPin('');
        onUnlock();
      } else {
        setError('Incorrect PIN. Please try again.');
      }
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#0B141A] flex items-center justify-center p-6">
      <div className="w-full max-w-sm bg-[#111B21] border border-[#2A3942] rounded-xl p-6 space-y-5">
        <div className="flex flex-col items-center text-center space-y-2">
          <div className="w-12 h-12 rounded-xl bg-[#00A884]/15 flex items-center justify-center text-[#00A884]">
            <Lock className="w-6 h-6" />
          </div>
          <h1 className="text-lg font-semibold text-[#E9EDEF]">Paksap Locked</h1>
          <p className="text-xs text-[#8696A0]">
            Enter your security PIN to unlock your encrypted conversations and call history.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <input
            type="password"
            inputMode="numeric"
            maxLength={12}
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            placeholder="Enter PIN"
            autoFocus
            className="w-full px-4 py-3 bg-[#202C33] border border-[#2A3942] rounded-lg text-center font-mono text-lg tracking-widest text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:border-[#00A884]"
          />
          {error && <p className="text-xs text-[#EA4335] text-center">{error}</p>}
          <button
            type="submit"
            disabled={checking || !pin.trim()}
            className="w-full py-2.5 px-4 bg-[#00A884] text-[#0B141A] font-semibold text-sm rounded-lg hover:bg-[#06CF9C] disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
          >
            <ShieldCheck className="w-4 h-4" />
            {checking ? 'Verifying...' : 'Unlock Paksap'}
          </button>
        </form>

        <div className="pt-2 border-t border-[#2A3942] text-center">
          <button
            onClick={onSignOut}
            className="text-xs text-[#8696A0] hover:text-[#E9EDEF] transition-colors"
          >
            Sign out of this account
          </button>
        </div>
      </div>
    </div>
  );
};

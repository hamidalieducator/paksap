import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  PhoneOff,
  PhoneCall,
  MonitorUp,
  Volume2,
  VolumeX,
  Lock,
  ShieldCheck,
  PictureInPicture2,
  Minimize2,
  Maximize2,
} from 'lucide-react';
import { ActiveCallSession } from '../types/paksap';

interface CallOverlayProps {
  call: ActiveCallSession | null;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  callStats: { rttMs: number | null; bitrateKbps: number | null; resolution: string | null };
  onAcceptCall: (asVideo: boolean) => void;
  onDeclineCall: () => void;
  onHangup: () => void;
  onToggleMic: () => void;
  onToggleCamera: () => void;
  onToggleSpeaker: () => void;
  onToggleScreenShare: () => void;
  onUpgradeToVideo: () => void;
}

export const CallOverlay: React.FC<CallOverlayProps> = ({
  call,
  localStream,
  remoteStream,
  callStats,
  onAcceptCall,
  onDeclineCall,
  onHangup,
  onToggleMic,
  onToggleCamera,
  onToggleSpeaker,
  onToggleScreenShare,
  onUpgradeToVideo,
}) => {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);

  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [minimized, setMinimized] = useState(false);
  const [audioLevels, setAudioLevels] = useState<number[]>([12, 16, 22, 14, 24, 18, 12]);
  const [showSasInfo, setShowSasInfo] = useState(false);

  // Elapsed duration timer
  useEffect(() => {
    if (!call || call.status !== 'connected' || !call.startedAtMs) {
      setElapsedSeconds(0);
      return;
    }
    const update = () => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - call.startedAtMs!) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [call?.status, call?.startedAtMs]);

  // Attach media streams cleanly
  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = localStream;
    }
  }, [localStream, call?.mediaType, call?.isCameraOff, minimized]);

  useEffect(() => {
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = remoteStream;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = remoteStream;
      remoteAudioRef.current.muted = Boolean(call?.isSpeakerMuted);
    }
  }, [remoteStream, call?.mediaType, call?.isSpeakerMuted, minimized]);

  // Real WebAudio AnalyserNode for live microphone waveform visualization
  useEffect(() => {
    if (!localStream || call?.isMicMuted || call?.status !== 'connected') {
      setAudioLevels([8, 8, 8, 8, 8, 8, 8]);
      return;
    }
    const audioTracks = localStream.getAudioTracks();
    if (audioTracks.length === 0) return;

    let rafId = 0;
    let ctx: AudioContext | null = null;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(localStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 32;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      const tick = () => {
        analyser.getByteFrequencyData(data);
        const bars: number[] = [];
        for (let i = 0; i < 7; i++) {
          const val = data[i + 1] ?? 0;
          bars.push(Math.max(8, Math.min(48, Math.round((val / 255) * 48))));
        }
        setAudioLevels(bars);
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    } catch {
      // AudioContext unavailable
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (ctx) {
        void ctx.close().catch(() => {});
      }
    };
  }, [localStream, call?.isMicMuted, call?.status]);

  if (!call || call.status === 'idle') return null;

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60).toString().padStart(2, '0');
    const s = (sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const handlePictureInPicture = async () => {
    if (remoteVideoRef.current && document.pictureInPictureEnabled) {
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        } else {
          await remoteVideoRef.current.requestPictureInPicture();
        }
      } catch {
        // Ignore if PiP disallowed
      }
    }
  };

  // Minimized floating compact call bar
  if (minimized) {
    return (
      <div className="fixed bottom-4 right-4 z-50 bg-[#111B21] border border-[#2A3942] rounded-xl px-4 py-3 shadow-2xl flex items-center gap-4">
        <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-full bg-[#202C33] overflow-hidden flex items-center justify-center text-sm font-semibold text-[#E9EDEF]">
            {call.peerPhoto ? (
              <img
                src={call.peerPhoto}
                alt={call.peerName}
                className="w-full h-full object-cover"
                referrerPolicy="no-referrer"
              />
            ) : (
              call.peerName.slice(0, 1).toUpperCase()
            )}
          </div>
          <div>
            <p className="text-sm font-semibold text-[#E9EDEF] leading-tight">{call.peerName}</p>
            <p className="text-xs text-[#00A884] font-mono tabular-nums">
              {call.status === 'connected' ? formatTimer(elapsedSeconds) : call.status}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={onToggleMic}
            aria-label={call.isMicMuted ? 'Unmute microphone' : 'Mute microphone'}
            className={`p-2 rounded-lg transition-colors ${
              call.isMicMuted ? 'bg-[#EA4335]/20 text-[#EA4335]' : 'bg-[#202C33] text-[#E9EDEF]'
            }`}
          >
            {call.isMicMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>
          <button
            onClick={() => setMinimized(false)}
            aria-label="Expand call"
            className="p-2 rounded-lg bg-[#202C33] text-[#E9EDEF] hover:bg-[#2A3942] transition-colors"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
          <button
            onClick={onHangup}
            aria-label="End call"
            className="p-2 rounded-lg bg-[#EA4335] text-white hover:bg-red-600 transition-colors"
          >
            <PhoneOff className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  // Incoming Ringing Modal
  if (call.status === 'ringing' && call.direction === 'incoming') {
    return (
      <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-6">
        <div className="w-full max-w-sm bg-[#111B21] border border-[#2A3942] rounded-2xl p-6 text-center space-y-6 shadow-2xl">
          <div className="flex items-center justify-center gap-1.5 text-xs text-[#00A884] font-medium">
            <Lock className="w-3.5 h-3.5" />
            <span>End-to-end encrypted {call.mediaType} call</span>
          </div>

          <div className="flex flex-col items-center space-y-3">
            <div className="w-24 h-24 rounded-full bg-[#202C33] border border-[#2A3942] overflow-hidden flex items-center justify-center text-2xl font-semibold text-[#E9EDEF]">
              {call.peerPhoto ? (
                <img
                  src={call.peerPhoto}
                  alt={call.peerName}
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              ) : (
                call.peerName.slice(0, 1).toUpperCase()
              )}
            </div>
            <div>
              <h2 className="text-xl font-semibold text-[#E9EDEF]">{call.peerName}</h2>
              <p className="text-sm text-[#8696A0] mt-0.5">
                Incoming Paksap {call.mediaType === 'video' ? 'video' : 'voice'} call...
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 pt-2">
            <button
              onClick={onDeclineCall}
              className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl bg-[#EA4335] text-white hover:bg-red-600 transition-colors"
            >
              <PhoneOff className="w-5 h-5" />
              <span className="text-xs font-medium">Decline</span>
            </button>

            <button
              onClick={() => onAcceptCall(false)}
              className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl bg-[#202C33] border border-[#2A3942] text-[#E9EDEF] hover:bg-[#2A3942] transition-colors"
            >
              <PhoneCall className="w-5 h-5 text-[#00A884]" />
              <span className="text-xs font-medium">Audio</span>
            </button>

            <button
              onClick={() => onAcceptCall(true)}
              className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl bg-[#00A884] text-[#0B141A] hover:bg-[#06CF9C] transition-colors"
            >
              <Video className="w-5 h-5" />
              <span className="text-xs font-semibold">Video</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isVideo = call.mediaType === 'video';
  const hasRemoteVideoTrack = Boolean(remoteStream && remoteStream.getVideoTracks().length > 0);

  return (
    <div className="fixed inset-0 z-50 bg-[#0B141A] flex flex-col">
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {/* Top Scrim Header */}
      <header className="relative z-20 flex items-center justify-between gap-4 px-5 py-4 bg-gradient-to-b from-black/80 to-transparent">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={() => setMinimized(true)}
            aria-label="Minimize call"
            className="p-2 rounded-lg bg-[#202C33]/80 text-[#E9EDEF] hover:bg-[#2A3942] transition-colors"
          >
            <Minimize2 className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-[#E9EDEF] truncate">{call.peerName}</h2>
              {call.isLoopbackEcho && (
                <span className="text-xs text-[#00A884] font-medium whitespace-nowrap">
                  · WebRTC Echo Test
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 text-xs text-[#8696A0]">
              <Lock className="w-3 h-3 text-[#00A884] shrink-0" />
              <span>End-to-end encrypted</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-[#E9EDEF]">
                {call.status === 'connected' ? formatTimer(elapsedSeconds) : call.status}
              </span>
              {callStats.rttMs !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{callStats.rttMs} ms</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => setShowSasInfo((prev) => !prev)}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#202C33]/90 border border-[#2A3942] text-xs font-mono text-[#E9EDEF] hover:bg-[#2A3942] transition-colors whitespace-nowrap"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[#00A884]" />
            <span>SAS: {call.sasCode || 'DERIVING'}</span>
          </button>

          {isVideo && hasRemoteVideoTrack && (
            <button
              onClick={() => void handlePictureInPicture()}
              aria-label="Picture in picture"
              className="p-2 rounded-lg bg-[#202C33]/90 border border-[#2A3942] text-[#E9EDEF] hover:bg-[#2A3942] transition-colors"
            >
              <PictureInPicture2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      {/* Optional SAS & Cipher Verification Popover */}
      {showSasInfo && (
        <div className="absolute top-16 right-5 z-30 w-80 bg-[#111B21] border border-[#2A3942] rounded-xl p-4 shadow-2xl space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#E9EDEF]">Call Security Verification</span>
            <span className="text-xs font-mono text-[#00A884]">{call.sasCode}</span>
          </div>
          <p className="text-xs text-[#8696A0] leading-relaxed">
            Compare this 8-character Short Authentication String with {call.peerName} verbally to
            confirm there is no man-in-the-middle interception.
          </p>
          <div className="pt-2 border-t border-[#2A3942] text-xs space-y-1 text-[#8696A0]">
            <div className="flex justify-between">
              <span>Media Cipher</span>
              <span className="font-mono text-[#E9EDEF]">{call.frameCipherMode}</span>
            </div>
            {callStats.bitrateKbps !== null && (
              <div className="flex justify-between">
                <span>Stream Bitrate</span>
                <span className="font-mono tabular-nums text-[#E9EDEF]">
                  {callStats.bitrateKbps} kbps
                </span>
              </div>
            )}
            {callStats.resolution && (
              <div className="flex justify-between">
                <span>Video Resolution</span>
                <span className="font-mono tabular-nums text-[#E9EDEF]">{callStats.resolution}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Main Stage: Video Stream or Acoustic Voice Stage */}
      <div className="relative flex-1 flex items-center justify-center overflow-hidden">
        {isVideo && hasRemoteVideoTrack ? (
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            muted={Boolean(call.isLoopbackEcho)}
            className="w-full h-full object-cover bg-[#0B141A]"
          />
        ) : (
          <div className="flex flex-col items-center justify-center text-center space-y-6 px-6">
            <div className="relative">
              <div className="w-32 h-32 rounded-full bg-[#202C33] border border-[#2A3942] overflow-hidden flex items-center justify-center text-4xl font-semibold text-[#E9EDEF]">
                {call.peerPhoto ? (
                  <img
                    src={call.peerPhoto}
                    alt={call.peerName}
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  call.peerName.slice(0, 1).toUpperCase()
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <h3 className="text-2xl font-semibold text-[#E9EDEF]">{call.peerName}</h3>
              <p className="text-sm text-[#8696A0]">
                {call.status === 'calling'
                  ? 'Ringing securely...'
                  : call.status === 'connecting'
                  ? 'Exchanging ECDH session keys...'
                  : isVideo
                  ? 'Waiting for peer video stream...'
                  : 'End-to-end encrypted voice channel'}
              </p>
            </div>

            {/* Real-time Audio Waveform Bars */}
            <div className="flex items-end justify-center gap-1.5 h-12" aria-label="Voice signal meter">
              {audioLevels.map((h, i) => (
                <div
                  key={i}
                  style={{ height: `${h}px` }}
                  className="w-1.5 rounded-full bg-[#00A884] transition-[height] duration-75"
                />
              ))}
            </div>

            <div className="text-xs text-[#8696A0] font-mono">
              {call.frameCipherMode}
            </div>
          </div>
        )}

        {/* Picture-in-Picture Local Video Preview */}
        {localStream && !call.isCameraOff && (isVideo || call.isScreenSharing) && (
          <div className="absolute bottom-24 right-5 w-40 sm:w-52 aspect-video rounded-xl overflow-hidden border border-[#2A3942] bg-[#111B21] shadow-2xl">
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover ${call.isScreenSharing ? '' : '-scale-x-100'}`}
            />
          </div>
        )}
      </div>

      {/* Bottom Call Controls Bar */}
      <footer className="relative z-20 px-6 py-5 bg-gradient-to-t from-black/90 via-black/70 to-transparent flex items-center justify-center">
        <div className="flex items-center gap-3 sm:gap-4 bg-[#111B21]/95 border border-[#2A3942] rounded-2xl px-4 py-3">
          <button
            onClick={onToggleSpeaker}
            aria-label={call.isSpeakerMuted ? 'Unmute speaker' : 'Mute speaker'}
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${
              call.isSpeakerMuted
                ? 'bg-[#2A3942] text-[#EA4335]'
                : 'bg-[#202C33] text-[#E9EDEF] hover:bg-[#2A3942]'
            }`}
          >
            {call.isSpeakerMuted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
          </button>

          {isVideo ? (
            <button
              onClick={onToggleCamera}
              aria-label={call.isCameraOff ? 'Turn camera on' : 'Turn camera off'}
              className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${
                call.isCameraOff
                  ? 'bg-[#2A3942] text-[#EA4335]'
                  : 'bg-[#202C33] text-[#E9EDEF] hover:bg-[#2A3942]'
              }`}
            >
              {call.isCameraOff ? <VideoOff className="w-5 h-5" /> : <Video className="w-5 h-5" />}
            </button>
          ) : (
            <button
              onClick={onUpgradeToVideo}
              aria-label="Switch to video call"
              className="min-w-[44px] min-h-[44px] px-3 flex items-center justify-center gap-1.5 rounded-xl bg-[#202C33] text-[#E9EDEF] hover:bg-[#2A3942] transition-colors text-xs font-medium whitespace-nowrap"
            >
              <Video className="w-4 h-4 text-[#00A884]" />
              <span className="hidden sm:inline">Video</span>
            </button>
          )}

          <button
            onClick={onToggleScreenShare}
            aria-label={call.isScreenSharing ? 'Stop screen sharing' : 'Share screen'}
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${
              call.isScreenSharing
                ? 'bg-[#00A884] text-[#0B141A]'
                : 'bg-[#202C33] text-[#E9EDEF] hover:bg-[#2A3942]'
            }`}
          >
            <MonitorUp className="w-5 h-5" />
          </button>

          <button
            onClick={onToggleMic}
            aria-label={call.isMicMuted ? 'Unmute microphone' : 'Mute microphone'}
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${
              call.isMicMuted
                ? 'bg-[#EA4335]/20 text-[#EA4335]'
                : 'bg-[#202C33] text-[#E9EDEF] hover:bg-[#2A3942]'
            }`}
          >
            {call.isMicMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
          </button>

          <button
            onClick={onHangup}
            aria-label="End call"
            className="min-w-[56px] min-h-[44px] px-5 flex items-center justify-center rounded-xl bg-[#EA4335] text-white hover:bg-red-600 transition-colors"
          >
            <PhoneOff className="w-5 h-5" />
          </button>
        </div>
      </footer>
    </div>
  );
};

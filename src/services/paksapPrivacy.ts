import { PrivacyScope, UserPublicProfile } from '../types/paksap';

export function generateDeterministicPaksapCode(uid: string): string {
  let hash = 0;
  for (let i = 0; i < uid.length; i++) {
    hash = (hash * 31 + uid.charCodeAt(i)) >>> 0;
  }
  const suffix = hash.toString(36).toUpperCase().padStart(6, '0').slice(0, 6);
  return `PK-${suffix}`;
}

export function getDeterministicConvId(uidA: string, uidB: string): string {
  return uidA < uidB ? `${uidA}_${uidB}` : `${uidB}_${uidA}`;
}

export function canSeeScopedField(params: {
  scope: PrivacyScope | undefined;
  isBlocked: boolean;
  viewerInPeerContacts: boolean;
}): boolean {
  const { scope = 'everyone', isBlocked, viewerInPeerContacts } = params;
  if (isBlocked) return false;
  if (scope === 'nobody') return false;
  if (scope === 'contacts') return viewerInPeerContacts;
  return true;
}

export function formatLastSeen(timestampMs: number | null, isOnline: boolean, hidden: boolean): string {
  if (hidden) return '';
  if (isOnline) return 'online';
  if (!timestampMs) return 'offline';
  const d = new Date(timestampMs);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return `last seen today at ${timeStr}`;
  return `last seen ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} at ${timeStr}`;
}

export function applyWhatsAppPrivacyMask(params: {
  profile: UserPublicProfile | null;
  isBlocked: boolean;
  viewerIsKnownContact: boolean;
}) {
  const { profile, isBlocked, viewerIsKnownContact } = params;
  if (!profile) {
    return {
      photoUrl: '',
      about: '',
      canSeeLastSeen: false,
    };
  }
  const showPhoto = canSeeScopedField({
    scope: profile.privacyPhoto,
    isBlocked,
    viewerInPeerContacts: viewerIsKnownContact,
  });
  const showAbout = canSeeScopedField({
    scope: profile.privacyAbout,
    isBlocked,
    viewerInPeerContacts: viewerIsKnownContact,
  });
  const showLastSeen = canSeeScopedField({
    scope: profile.privacyLastSeen,
    isBlocked,
    viewerInPeerContacts: viewerIsKnownContact,
  });

  return {
    photoUrl: showPhoto ? profile.photoUrl : '',
    about: showAbout ? profile.about : '',
    canSeeLastSeen: showLastSeen,
  };
}

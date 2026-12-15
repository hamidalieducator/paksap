import type { StoredIdentityBundle } from './paksapCrypto';
import {
  bytesToBase64Url,
  base64UrlToBytes,
  sha256Hex,
  importEcdhPublic,
  importEcdsaPublic,
  importEcdsaPrivate,
} from './cryptoPrimitives';

/**
 * Ephemeral Call Key Agreement + Short Authentication String (SAS)
 */
export async function generateEphemeralCallKey(): Promise<{
  publicKeyB64: string;
  privateKey: CryptoKey;
}> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const pubRaw = await crypto.subtle.exportKey('spki', pair.publicKey);
  return {
    publicKeyB64: bytesToBase64Url(new Uint8Array(pubRaw)),
    privateKey: pair.privateKey,
  };
}

export async function signCallPayload(
  payload: string,
  identity: StoredIdentityBundle
): Promise<string> {
  const signKey = await importEcdsaPrivate(identity.identitySignPrivJwk);
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signKey,
    new TextEncoder().encode(payload)
  );
  return bytesToBase64Url(new Uint8Array(sigBuf));
}

export async function verifyCallPayload(
  payload: string,
  signatureB64: string,
  peerSignPubB64: string
): Promise<boolean> {
  try {
    const verifyKey = await importEcdsaPublic(peerSignPubB64);
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      verifyKey,
      base64UrlToBytes(signatureB64),
      new TextEncoder().encode(payload)
    );
  } catch {
    return false;
  }
}

export async function deriveCallSessionSecrets(
  myPrivateKey: CryptoKey,
  peerPublicKeyB64: string,
  callId: string
): Promise<{ frameKeyBytes: Uint8Array; sasCode: string }> {
  const peerPub = await importEcdhPublic(peerPublicKeyB64);
  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerPub },
    myPrivateKey,
    256
  );
  const hkdfKey = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveBits']);
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new TextEncoder().encode(`Paksap-Call-${callId}`),
      info: new TextEncoder().encode('Paksap-SRTP-Frame-Key-v1'),
    },
    hkdfKey,
    256
  );
  const frameKeyBytes = new Uint8Array(derived);
  const sasHex = (await sha256Hex(frameKeyBytes)).slice(0, 8).toUpperCase();
  const sasCode = `${sasHex.slice(0, 4)}-${sasHex.slice(4, 8)}`;
  return { frameKeyBytes, sasCode };
}

/**
 * WebRTC Encoded Streams Frame Cipher (Double-Encryption on top of DTLS-SRTP)
 * Preserves first 10 unencrypted RTP codec header bytes (VP8/Opus payload header)
 * so WebRTC packetization stays intact while audio/video frame bodies are encrypted.
 */
export function attachEncodedFrameTransform(
  transceiverOrSender: RTCRtpSender | RTCRtpReceiver,
  direction: 'encrypt' | 'decrypt',
  frameKeyBytes: Uint8Array
): boolean {
  const anyObj = transceiverOrSender as unknown as {
    createEncodedStreams?: () => {
      readable: ReadableStream<{ data: ArrayBuffer }>;
      writable: WritableStream<{ data: ArrayBuffer }>;
    };
  };
  if (typeof anyObj.createEncodedStreams !== 'function') {
    return false;
  }

  try {
    const streams = anyObj.createEncodedStreams();
    const keyLen = frameKeyBytes.length;
    const HEADER_PRESERVE = 10;

    const transform = new TransformStream<{ data: ArrayBuffer }, { data: ArrayBuffer }>({
      transform(encodedFrame, controller) {
        const view = new Uint8Array(encodedFrame.data);
        if (view.length > HEADER_PRESERVE) {
          const out = new Uint8Array(view.length);
          out.set(view.subarray(0, HEADER_PRESERVE), 0);
          for (let i = HEADER_PRESERVE; i < view.length; i++) {
            const keyByte = frameKeyBytes[(i + view[0]) % keyLen];
            out[i] = view[i] ^ keyByte;
          }
          encodedFrame.data = out.buffer;
        }
        controller.enqueue(encodedFrame);
      },
    });

    streams.readable.pipeThrough(transform).pipeTo(streams.writable).catch(() => {});
    void direction;
    return true;
  } catch {
    return false;
  }
}

# Paksap

Paksap is a React + TypeScript encrypted messaging application with Firebase Authentication, Firestore, WebRTC signalling, and QR-based linked-device pairing.

## Local development

Prerequisites: Node.js 22+ and npm.

1. Install dependencies: `npm install`
2. Copy `.env.example` to `.env` and configure the required secrets.
3. Configure `firebase-applet-config.json` with the Firebase project's web configuration.
4. Run the application: `npm run dev`
5. Build the frontend: `npm run build`
6. Type-check: `npm run lint`
7. Run QR pairing tests: `npm run test:pairing`

## QR linked-device login

The current source includes the PC QR display, mobile camera scanner, explicit approval/rejection, one-time claim, short QR expiry, per-PC key identity, linked-device listing, and device revocation UI. The PC QR code does not contain a Firebase token, browser-binding token, or private key. The mobile account must authenticate with Firebase before scanning and approving a PC.

### Production deployment blocker

**Do not deploy QR pairing to production yet.** `src/server/pairingEngine.ts` currently stores pairing requests, linked devices, sessions, revocations, and rate-limit buckets in process memory (`Map`/`Set`). A server restart or multi-instance deployment loses this state and can invalidate or desynchronise sessions. Production startup now fails closed until this is replaced with a persistent transactional store and shared rate limiting. This guard is intentional; do not remove it as a workaround.

A production implementation must persist pairing requests, device records, session records, revocation state, and single-use claim state. Approval and claim must use database transactions/conditional writes. Rate limiting must be shared across instances. Configure a stable `PAKSAP_SESSION_SECRET` (at least 32 characters) in the server secret manager; never expose it to Vite/client environment variables.

## Phone-number authentication status

The current app still uses Firebase Google Sign-In. It does **not** implement phone-number authentication or carrier-based silent verification. A normal browser cannot reliably read a SIM phone number or prove control of it. Silent verification requires a supported carrier/provider integration and, depending on provider, a native Android/iOS application or an approved network flow. Do not fake this by reading device metadata or trusting a typed number. Choose a provider and obtain its server credentials before implementation.

Firebase Phone Authentication is an SMS-OTP flow; it is not silent verification. It should not be substituted if the product requirement is explicitly no SMS.

## Security notes

- HTTPS is required for camera access and secure sessions.
- Configure Express proxy trust only for the actual trusted reverse-proxy topology.
- Never put private keys, Firebase ID tokens, or permanent session credentials in QR payloads.
- Keep the Firebase Admin service account and `PAKSAP_SESSION_SECRET` server-side.
- Review `security_spec.md` before deployment.

import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const PROJECT_ID = 'virtual-airlock-0zp2g';
const DATABASE_ID = 'ai-studio-62b30bc2-788e-4cde-83b1-6385cf14ebe8';

const app =
  getApps().find((existing) => existing.name === 'paksap-admin') ??
  initializeApp(
    {
      credential: applicationDefault(),
      projectId: PROJECT_ID,
    },
    'paksap-admin'
  );

export const pairingDb = getFirestore(app, DATABASE_ID);
export { PROJECT_ID, DATABASE_ID };

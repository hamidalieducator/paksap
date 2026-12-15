import { pairingDb } from './src/server/firestore.ts';

try {
  const collections = await pairingDb.listCollections();

  console.log('FIRESTORE MODULE: SUCCESS');
  console.log('DATABASE: CONNECTED');
  console.log('COLLECTIONS:', collections.map((collection) => collection.id));
} catch (error) {
  console.error('FIRESTORE MODULE: FAILED');
  console.error(error);
  process.exitCode = 1;
}

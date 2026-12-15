const { initializeApp, applicationDefault } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

(async () => {
  const app = initializeApp({
    credential: applicationDefault(),
    projectId: "virtual-airlock-0zp2g"
  }, "paksap-adc-check");

  try {
    const db = getFirestore(
      app,
      "ai-studio-62b30bc2-788e-4cde-83b1-6385cf14ebe8"
    );

    const collections = await db.listCollections();

    console.log("ADMIN SDK CONNECTION: SUCCESS");
    console.log("DATABASE: CONNECTED");
    console.log("ROOT COLLECTIONS:", collections.map(c => c.id));
  } catch (error) {
    console.error("CONNECTION FAILED:", error.code || error.message);
    process.exitCode = 1;
  } finally {
    await app.delete();
  }
})();

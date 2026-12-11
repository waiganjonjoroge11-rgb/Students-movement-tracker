const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldPath } = require("firebase-admin/firestore");

initializeApp();

const db = getFirestore();
const PRIMARY_ADMIN_EMAIL = "waiganjoinfinix@gmail.com";
const DRIVER_RECORD_COLLECTIONS = [
  "attendance",
  "pickup_records",
  "movement_history",
  "movements"
];


exports.permanentlyDeleteDriver = onCall({ timeoutSeconds: 540, memory: "512MiB" }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Sign in as an administrator first.");
  }

  const callerEmail = String(request.auth.token.email || "").trim().toLowerCase();
  let isAdmin = callerEmail === PRIMARY_ADMIN_EMAIL;
  if (!isAdmin) {
    const callerProfile = await db.collection("users").doc(request.auth.uid).get();
    isAdmin = callerProfile.exists &&
      String(callerProfile.get("role") || "").toLowerCase() === "admin";
  }
  if (!isAdmin) {
    throw new HttpsError("permission-denied", "Only an administrator can permanently delete a driver.");
  }

  const driverUid = String(request.data?.driverUid || "").trim();
  if (!driverUid || driverUid.length > 128 || driverUid === request.auth.uid) {
    throw new HttpsError("invalid-argument", "A valid driver account ID is required.");
  }

  const userRef = db.collection("users").doc(driverUid);
  const userSnap = await userRef.get();
  if (!userSnap.exists || String(userSnap.get("role") || "").toLowerCase() !== "driver") {
    throw new HttpsError("not-found", "The driver profile was not found or is no longer a driver account.");
  }
  const driverEmail = String(userSnap.get("email") || "").trim().toLowerCase();

  const refsByPath = new Map();
  for (const collectionName of DRIVER_RECORD_COLLECTIONS) {
    const collectionRef = db.collection(collectionName);
    const queries = [collectionRef.where("driverUid", "==", driverUid)];
    if (driverEmail) queries.push(collectionRef.where("driverEmail", "==", driverEmail));
    const snapshots = await Promise.all(queries.map((q) => q.get()));
    for (const snapshot of snapshots) {
      for (const record of snapshot.docs) refsByPath.set(record.ref.path, record.ref);
    }
  }

  // Remove the Authentication identity first. Keep the Firestore driver profile
  // until all data cleanup succeeds so an administrator can safely retry failures.
  try {
    await getAuth().deleteUser(driverUid);
  } catch (error) {
    if (error.code !== "auth/user-not-found") {
      throw new HttpsError("internal", "The Firebase login could not be deleted; no driver records were removed.", { code: error.code });
    }
  }

  const refs = [
    ...refsByPath.values(),
    db.collection("driver_public_profiles").doc(driverUid),
    userRef
  ];
  for (let offset = 0; offset < refs.length; offset += 450) {
    const batch = db.batch();
    for (const ref of refs.slice(offset, offset + 450)) batch.delete(ref);
    await batch.commit();
  }

  return { success: true, deletedRecords: refsByPath.size };
});

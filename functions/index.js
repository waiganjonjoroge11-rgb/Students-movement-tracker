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


// School managers may permanently delete only parent and driver accounts belonging
// to their own school. Authentication identities and Firestore access are both revoked.
exports.permanentlyDeleteSchoolUser = onCall({ timeoutSeconds: 540, memory: "512MiB" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  const caller = await db.collection("users").doc(request.auth.uid).get();
  if (!caller.exists || caller.get("role") !== "school_management" || caller.get("active") === false || !caller.get("schoolId")) {
    throw new HttpsError("permission-denied", "Only an active school-management account can do this.");
  }
  const schoolId = String(caller.get("schoolId"));
  const uid = String(request.data?.uid || "").trim();
  if (!uid || uid.length > 128 || uid === request.auth.uid) throw new HttpsError("invalid-argument", "A valid account ID is required.");
  const userRef = db.collection("users").doc(uid);
  const user = await userRef.get();
  if (!user.exists || user.get("schoolId") !== schoolId || !["driver", "parent"].includes(user.get("role"))) {
    throw new HttpsError("not-found", "That parent or driver account does not belong to your school.");
  }
  const role = user.get("role");
  const email = String(user.get("email") || "").trim().toLowerCase();
  const refs = new Map();
  if (role === "driver") {
    for (const name of DRIVER_RECORD_COLLECTIONS) {
      const col = db.collection(name);
      const queries = [col.where("schoolId", "==", schoolId).where("driverUid", "==", uid)];
      if (email) queries.push(col.where("schoolId", "==", schoolId).where("driverEmail", "==", email));
      const results = await Promise.all(queries.map(q => q.get()));
      for (const result of results) for (const d of result.docs) refs.set(d.ref.path, d.ref);
    }
  }
  const studentCollections = ["Students", "students"];
  const relatedStudents = [];
  for (const name of studentCollections) {
    const col = db.collection(name);
    const field = role === "driver" ? "schoolId" : "schoolId";
    const snap = await col.where(field, "==", schoolId).get();
    for (const student of snap.docs) {
      const data = student.data();
      if (role === "driver" && [data.driverUid, data.assignedDriverUid].includes(uid)) {
        relatedStudents.push({ ref: student.ref, data });
      } else if (role === "parent" && (data.parentUid === uid || data.parentEmail === email)) {
        relatedStudents.push({ ref: student.ref, data });
      }
    }
  }
  try { await getAuth().deleteUser(uid); }
  catch (error) {
    if (error.code !== "auth/user-not-found") throw new HttpsError("internal", "Could not delete the login; no school records were changed.", { code: error.code });
  }
  const writes = [...refs.values()];
  writes.push(db.collection("driver_public_profiles").doc(uid), userRef);
  for (const item of relatedStudents) {
    const next = { ...item.data };
    if (role === "driver") {
      if (next.driverUid === uid) next.driverUid = "";
      if (next.assignedDriverUid === uid) next.assignedDriverUid = "";
    } else {
      if (next.parentUid === uid) delete next.parentUid;
      if (next.parentEmail === email) delete next.parentEmail;
      delete next.parentName;
    }
    writes.push({ update: async () => item.ref.set(next, { merge: false }) });
  }
  for (let i = 0; i < writes.length; i += 400) {
    const batch = db.batch();
    for (const item of writes.slice(i, i + 400)) {
      if (typeof item.update === "function") continue;
      batch.delete(item);
    }
    await batch.commit();
  }
  for (const item of relatedStudents) {
    const next = { ...item.data };
    if (role === "driver") {
      if (next.driverUid === uid) next.driverUid = "";
      if (next.assignedDriverUid === uid) next.assignedDriverUid = "";
    } else {
      if (next.parentUid === uid) delete next.parentUid;
      if (next.parentEmail === email) delete next.parentEmail;
      delete next.parentName;
    }
    await item.ref.set(next, { merge: false });
  }
  return { success: true, role, deletedMovementRecords: refs.size };
});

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
  const recordRefs = new Map();
  if (role === "driver") {
    for (const name of DRIVER_RECORD_COLLECTIONS) {
      const col = db.collection(name);
      const queries = [col.where("driverUid", "==", uid)];
      if (email) queries.push(col.where("driverEmail", "==", email));
      const results = await Promise.all(queries.map(q => q.get()));
      for (const result of results) {
        for (const d of result.docs) {
          if (d.get("schoolId") === schoolId) recordRefs.set(d.ref.path, d.ref);
        }
      }
    }
  }
  const relatedStudents = [];
  for (const name of ["Students", "students"]) {
    const snap = await db.collection(name).where("schoolId", "==", schoolId).get();
    for (const student of snap.docs) {
      const data = student.data();
      const matches = role === "driver"
        ? data.driverUid === uid || data.assignedDriverUid === uid
        : data.parentUid === uid || (email && data.parentEmail === email);
      if (matches) relatedStudents.push({ ref: student.ref, data });
    }
  }
  // Delete the Firebase login first. If a later Firestore write fails, the
  // profile remains and this callable can safely be retried.
  try { await getAuth().deleteUser(uid); }
  catch (error) {
    if (error.code !== "auth/user-not-found") {
      throw new HttpsError("internal", "Could not delete the login; no school records were changed.", { code: error.code });
    }
  }
  const deleteRefs = [...recordRefs.values(), db.collection("driver_public_profiles").doc(uid), userRef];
  for (let i = 0; i < deleteRefs.length; i += 450) {
    const batch = db.batch();
    for (const ref of deleteRefs.slice(i, i + 450)) batch.delete(ref);
    await batch.commit();
  }
  for (let i = 0; i < relatedStudents.length; i += 450) {
    const batch = db.batch();
    for (const item of relatedStudents.slice(i, i + 450)) {
      const next = { ...item.data };
      if (role === "driver") {
        if (next.driverUid === uid) next.driverUid = "";
        if (next.assignedDriverUid === uid) next.assignedDriverUid = "";
      } else {
        if (next.parentUid === uid) delete next.parentUid;
        if (email && next.parentEmail === email) delete next.parentEmail;
        delete next.parentName;
      }
      batch.set(item.ref, next);
    }
    await batch.commit();
  }
  return { success: true, role, deletedMovementRecords: recordRefs.size };
});


const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { getMessaging } = require("firebase-admin/messaging");

// Send a push alert only for actual picked-up and dropped-off records.
exports.notifyParentsOfStudentMovement = onDocumentCreated("pickup_records/{recordId}", async (event) => {
  const record = event.data?.data();
  if (!record) return;
  const status = String(record.status || "").toLowerCase();
  const kind = status === "picked" || status === "picked_up" || status === "picked-up"
    ? "pickup"
    : status === "dropped" || status === "dropped_off" || status === "dropped-off"
      ? "dropoff" : null;
  if (!kind || !record.studentId || !record.schoolId) return;

  const parents = await db.collection("users")
    .where("role", "==", "parent")
    .where("studentIds", "array-contains", String(record.studentId))
    .get();
  const eligible = parents.docs.filter(parent => parent.get("schoolId") === record.schoolId && parent.get("active") !== false);
  if (!eligible.length) return;

  const tokenDocs = [];
  for (const parent of eligible) {
    const tokens = await parent.ref.collection("fcmTokens").get();
    for (const tokenDoc of tokens.docs) {
      const token = String(tokenDoc.get("token") || tokenDoc.id || "");
      if (token) tokenDocs.push({ token, ref: tokenDoc.ref });
    }
  }
  if (!tokenDocs.length) return;

  const studentName = String(record.studentName || "Your child");
  const driverName = String(record.driverName || record.name || "the assigned driver");
  const title = kind === "pickup" ? "Child picked up" : "Safe drop-off confirmed";
  const eventTime = record.createdAt?.toDate ? record.createdAt.toDate().toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit" }) : "";
  const body = kind === "pickup"
    ? studentName + " has been picked up by " + driverName + (eventTime ? " at " + eventTime : "") + "."
    : studentName + " has been safely dropped off by " + driverName + (eventTime ? " at " + eventTime : "") + ".";
  for (let i = 0; i < tokenDocs.length; i += 500) {
    const batch = tokenDocs.slice(i, i + 500);
    const response = await getMessaging().sendEachForMulticast({
      tokens: batch.map(item => item.token),
      notification: { title, body },
      data: { type: kind, studentId: String(record.studentId), recordId: String(event.params.recordId) },
      webpush: { notification: { title, body, icon: "/favicon.ico", tag: "student-" + record.studentId + "-" + event.params.recordId }, fcmOptions: { link: "/" } }
    });
    const stale = [];
    response.responses.forEach((result, index) => {
      if (!result.success && ["messaging/invalid-registration-token", "messaging/registration-token-not-registered"].includes(result.error?.code)) stale.push(batch[index].ref);
    });
    for (const ref of stale) await ref.delete();
  }
});

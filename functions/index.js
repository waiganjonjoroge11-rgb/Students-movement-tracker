const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldPath, FieldValue } = require("firebase-admin/firestore");
const { defineSecret, defineString } = require("firebase-functions/params");
const AT_API_KEY = defineSecret("AT_API_KEY");
const AT_USERNAME = defineString("AT_USERNAME");
const AT_SENDER_ID = defineString("AT_SENDER_ID", { default: "" });

initializeApp();

// Automatically remove old GPS-only tracking points every hour. Pickup,
// drop-off, attendance, and other movement history records are preserved.
exports.clearExpiredVehicleTracking = onSchedule(
  { schedule: "every 60 minutes", timeZone: "Africa/Nairobi", memory: "256MiB", timeoutSeconds: 540 },
  async () => {
    const cutoff = new Date(Date.now() - 12 * 60 * 60 * 1000);
    let deleted = 0;
    while (true) {
      const expired = await db.collection("movement_history")
        .where("type", "==", "vehicle-location")
        .where("createdAt", "<", cutoff)
        .orderBy("createdAt", "asc")
        .limit(400)
        .get();
      if (expired.empty) break;
      const batch = db.batch();
      for (const point of expired.docs) batch.delete(point.ref);
      await batch.commit();
      deleted += expired.size;
      if (expired.size < 400) break;
    }
    console.log(`Expired vehicle GPS points deleted: ${deleted}`);
    return { deleted };
  }
);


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
  if (!user.exists || user.get("schoolId") !== schoolId || !["driver", "parent", "child_minder"].includes(user.get("role"))) {
    throw new HttpsError("not-found", "That driver, parent or child minder account does not belong to your school.");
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




function normalizeKenyanSmsPhone(value) {
  let phone = String(value || "").replace(/[\s()-]/g, "");
  if (phone.startsWith("0")) phone = "+254" + phone.slice(1);
  else if (phone.startsWith("254")) phone = "+" + phone;
  else if (/^[17]\d{8}$/.test(phone)) phone = "+254" + phone;
  if (!/^\+254[17]\d{8}$/.test(phone)) {
    throw new HttpsError("invalid-argument", "A valid Kenyan mobile number is required (07…, 01… or +254…).");
  }
  return phone;
}

exports.sendSchoolParentSms = onCall({ timeoutSeconds: 120, memory: "256MiB", secrets: [AT_API_KEY] }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in as school management first.");
  const callerSnap = await db.collection("users").doc(request.auth.uid).get();
  if (!callerSnap.exists || callerSnap.get("role") !== "school_management" || callerSnap.get("active") === false || !callerSnap.get("schoolId")) {
    throw new HttpsError("permission-denied", "Only an active school-management account can send parent SMS messages.");
  }
  const schoolId = String(callerSnap.get("schoolId"));
  const message = String(request.data?.message || "").trim();
  const parentUids = [...new Set((Array.isArray(request.data?.parentUids) ? request.data.parentUids : []).map(x => String(x).trim()).filter(Boolean))];
  if (!message || message.length > 480) throw new HttpsError("invalid-argument", "SMS message must contain 1–480 characters.");
  if (!parentUids.length || parentUids.length > 100) throw new HttpsError("invalid-argument", "Select between 1 and 100 parents.");
  const username = AT_USERNAME.value();
  const apiKey = AT_API_KEY.value();
  if (!username || !apiKey || username === "sandbox") {
    throw new HttpsError("failed-precondition", "Configure a live Africa's Talking username and AT_API_KEY Firebase secret before sending SMS.");
  }
  const results = [];
  for (const uid of parentUids) {
    const parentSnap = await db.collection("users").doc(uid).get();
    if (!parentSnap.exists || parentSnap.get("role") !== "parent" || parentSnap.get("schoolId") !== schoolId || parentSnap.get("active") === false) {
      results.push({ uid, status: "failed", reason: "Parent account is not active or does not belong to this school." });
      continue;
    }
    const parent = parentSnap.data();
    let phone;
    try { phone = normalizeKenyanSmsPhone(parent.phone || parent.phoneNumber || parent.mobile || parent.parentContact); }
    catch (error) {
      results.push({ uid, status: "failed", reason: error.message });
      await db.collection("parent_sms_logs").add({ schoolId, parentUid: uid, parentName: parent.name || "Parent", phone: String(parent.phone || parent.phoneNumber || parent.mobile || ""), message, status: "failed", providerStatus: error.message, sentBy: request.auth.uid, createdAt: FieldValue.serverTimestamp() });
      continue;
    }
    try {
      const form = new URLSearchParams({ username, to: phone, message });
      if (AT_SENDER_ID.value()) form.set("from", AT_SENDER_ID.value());
      const response = await fetch("https://api.africastalking.com/version1/messaging", {
        method: "POST",
        headers: { apiKey, Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString()
      });
      const payload = await response.json().catch(() => ({}));
      const recipient = payload?.SMSMessageData?.Recipients?.[0];
      const ok = response.ok && recipient && String(recipient.statusCode) === "101";
      const providerStatus = recipient?.status || payload?.SMSMessageData?.Message || response.statusText || "Provider did not confirm acceptance";
      const status = ok ? "accepted" : "failed";
      await db.collection("parent_sms_logs").add({ schoolId, parentUid: uid, parentName: parent.name || "Parent", phone, message, status, providerStatus: String(providerStatus).slice(0, 300), messageId: recipient?.messageId || "", cost: recipient?.cost || "", sentBy: request.auth.uid, createdAt: FieldValue.serverTimestamp() });
      results.push({ uid, status, providerStatus });
    } catch (error) {
      await db.collection("parent_sms_logs").add({ schoolId, parentUid: uid, parentName: parent.name || "Parent", phone, message, status: "failed", providerStatus: String(error.message || error).slice(0, 300), sentBy: request.auth.uid, createdAt: FieldValue.serverTimestamp() });
      results.push({ uid, status: "failed", reason: String(error.message || error) });
    }
  }
  return { accepted: results.filter(x => x.status === "accepted").length, failed: results.filter(x => x.status === "failed").length, results };
});

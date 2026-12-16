const PROJECT_ID = "student-movement-tracker";
const FIREBASE_API_KEY = "AIzaSyDY1k8XnAEocRbO47oh_m60EA90lVqhews";
const BUCKET = "driver-photos";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-file-name, x-student-id, x-school-id",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  let stage = "Firebase token verification";
  try {
    const match = (req.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
    if (!match) return json({ error: "Please sign in again before uploading a student photo." }, 401);
    const token = match[1];

    const verifyResponse = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: token }),
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!verifyResponse.ok) {
      const detail = (await verifyResponse.text()).slice(0, 200);
      return json({ error: `Firebase sign-in verification failed (HTTP ${verifyResponse.status}). ${detail}` }, 401);
    }
    const identity = await verifyResponse.json();
    const uid = identity.users?.[0]?.localId;
    if (!uid) return json({ error: "Firebase did not return a valid signed-in user." }, 401);

    stage = "school account verification";
    const profileUrl = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/users/${uid}?key=${FIREBASE_API_KEY}`;
    const profileResponse = await fetch(profileUrl, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!profileResponse.ok) {
      const detail = (await profileResponse.text()).slice(0, 200);
      const status = profileResponse.status === 429 ? 429 : 403;
      return json({
        error: profileResponse.status === 429
          ? "Firebase Firestore quota is exhausted. The photo was not uploaded. Your student details may already be saved; retry the photo after the quota resets or the Firebase project owner enables billing."
          : `Could not verify your school account (Firestore HTTP ${profileResponse.status}). ${detail}`,
        code: profileResponse.status === 429 ? "FIRESTORE_QUOTA_EXCEEDED" : "SCHOOL_ACCOUNT_VERIFICATION_FAILED",
        retryable: profileResponse.status === 429,
      }, status);
    }
    const userProfile = await profileResponse.json();
    const role = userProfile.fields?.role?.stringValue || "";
    const schoolId = userProfile.fields?.schoolId?.stringValue || "";
    const active = userProfile.fields?.active?.booleanValue !== false;
    if (role !== "school_management" || !schoolId || !active) {
      return json({ error: "Only an active school management account can upload student photos." }, 403);
    }
    if ((req.headers.get("x-school-id") || "") !== schoolId) {
      return json({ error: "Student photo upload is limited to your assigned school." }, 403);
    }

    stage = "image validation";
    const studentId = (req.headers.get("x-student-id") || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 128);
    if (!studentId) return json({ error: "A valid student record ID is required." }, 400);
    const contentType = req.headers.get("Content-Type") || "";
    if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
      return json({ error: "Only JPG, PNG or WEBP images are accepted." }, 415);
    }
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (!bytes.length || bytes.length > 5 * 1024 * 1024) {
      return json({ error: "Image must be between 1 byte and 5 MB." }, 413);
    }

    stage = "Storage upload";
    const safeSchoolId = schoolId.replace(/[^a-zA-Z0-9_-]/g, "_");
    const path = `school-students/${safeSchoolId}/${studentId}/profile`;
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const secretKeysRaw = Deno.env.get("SUPABASE_SECRET_KEYS");
    let serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (secretKeysRaw) {
      try {
        const secretKeys = JSON.parse(secretKeysRaw);
        serviceKey = secretKeys.default || secretKeys.service_role || serviceKey;
      } catch {
        console.error("SUPABASE_SECRET_KEYS is not valid JSON.");
      }
    }
    if (!supabaseUrl || !serviceKey) {
      return json({ error: "Supabase Storage credentials are missing from Edge Function secrets." }, 500);
    }
    const upload = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serviceKey}`,
        apikey: serviceKey,
        "Content-Type": contentType,
        "x-upsert": "true",
      },
      body: bytes,
      signal: AbortSignal.timeout(20000),
    });
    if (!upload.ok) {
      const detail = (await upload.text()).slice(0, 300);
      return json({ error: `Storage rejected the student photo (HTTP ${upload.status}): ${detail}` }, 502);
    }
    return json({
      photoURL: `${supabaseUrl}/storage/v1/object/public/${BUCKET}/${path}`,
      photoPath: path,
      uid,
    }, 200);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Student photo upload failed.";
    console.error(`Student photo upload failed during ${stage}:`, message);
    const timeout = message.toLowerCase().includes("timed out") || message.toLowerCase().includes("timeout") || message.toLowerCase().includes("aborted");
    return json({ error: `Student photo upload failed during ${stage}: ${message}` }, timeout ? 504 : 500);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

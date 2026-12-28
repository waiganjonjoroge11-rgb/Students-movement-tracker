const PROJECT_ID = "student-movement-tracker";
const FIREBASE_API_KEY = "AIzaSyDY1k8XnAEocRbO47oh_m60EA90lVqhews";
const BUCKET = "driver-photos";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-file-name, x-file-owner-uid, x-student-id, x-record-id, x-photo-kind, x-school-id",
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

    // Firebase Auth verifies the ID token. This deliberately avoids a Firestore
    // profile read: a Firestore quota outage must not prevent photo storage.
    const verifyResponse = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: token }),
        signal: controllerSignal(8000),
      },
    );
    if (!verifyResponse.ok) {
      return json({ error: "Firebase sign-in verification failed. Sign in again and retry the photo." }, 401);
    }
    const identity = await verifyResponse.json();
    const uid = identity.users?.[0]?.localId;
    if (!uid || identity.users?.[0]?.disabled) {
      return json({ error: "This Firebase account is invalid or disabled." }, 401);
    }

    // Keep each uploader in their own immutable Storage namespace. A caller
    // cannot overwrite another account's student photo, even if they alter IDs.
    const ownerUid = (req.headers.get("x-file-owner-uid") || "").trim();
    if (!ownerUid || ownerUid !== uid) {
      return json({ error: "Photo ownership check failed. Only the signed-in school account can upload a profile photo." }, 403);
    }
    const schoolId = (req.headers.get("x-school-id") || "").trim();
    const photoKind = (req.headers.get("x-photo-kind") || "student").trim();
    const recordId = (req.headers.get("x-record-id") || req.headers.get("x-student-id") || "").trim();
    if (!schoolId || !["student", "child_minder", "driver", "vehicle"].includes(photoKind) || !/^[a-zA-Z0-9_-]{1,128}$/.test(recordId)) {
      return json({ error: "A valid school ID, photo type and record ID are required." }, 400);
    }

    stage = "image validation";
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
    const folder = photoKind === "student" ? "students" : photoKind === "child_minder" ? "child-minders" : photoKind === "driver" ? "drivers" : "vehicles";
    const path = `school-${folder}/${uid}/${safeSchoolId}/${recordId}/profile`;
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
      signal: controllerSignal(12000),
    });
    if (!upload.ok) {
      const detail = (await upload.text()).slice(0, 300);
      return json({ error: `Storage rejected the student photo (HTTP ${upload.status}): ${detail}` }, 502);
    }
    return json({
      photoURL: `${supabaseUrl}/storage/v1/object/public/${BUCKET}/${path}`,
      photoPath: path,
      uid,
      ownerUid: uid,
    }, 200);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Student photo upload failed.";
    console.error(`Student photo upload failed during ${stage}:`, message);
    const timeout = message.toLowerCase().includes("timed out") || message.toLowerCase().includes("timeout") || message.toLowerCase().includes("aborted");
    return json({ error: `Student photo upload failed during ${stage}: ${message}` }, timeout ? 504 : 500);
  }
});

function controllerSignal(ms: number) {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

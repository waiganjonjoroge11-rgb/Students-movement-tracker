import { createRemoteJWKSet, jwtVerify } from "https://deno.land/x/jose@v5.9.6/index.ts";

const PROJECT_ID = "student-movement-tracker";
const BUCKET = "driver-photos";
const JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));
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
  try {
    const match = (req.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
    if (!match) return json({ error: "A signed-in school management session is required." }, 401);
    const { payload } = await jwtVerify(match[1], JWKS, {
      issuer: `https://securetoken.google.com/${PROJECT_ID}`,
      audience: PROJECT_ID,
    });
    const uid = String(payload.sub || "");
    if (!uid) return json({ error: "Invalid Firebase user." }, 401);
    const firebaseToken = match[1];
    const profileResponse = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/users/${uid}`, {
      headers: { Authorization: `Bearer ${firebaseToken}` },
    });
    if (!profileResponse.ok) return json({ error: "Could not verify the school management profile." }, 403);
    const userProfile = await profileResponse.json();
    const role = userProfile.fields?.role?.stringValue || "";
    const schoolId = userProfile.fields?.schoolId?.stringValue || "";
    const active = userProfile.fields?.active?.booleanValue !== false;
    if (role !== "school_management" || !schoolId || !active) return json({ error: "Only an active school management account can upload student photos." }, 403);
    const requestedSchoolId = req.headers.get("x-school-id") || "";
    if (requestedSchoolId !== schoolId) return json({ error: "Student photo upload is limited to your assigned school." }, 403);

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
    const path = `school-students/${schoolId}/${studentId}/profile`;
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const secretKeysRaw = Deno.env.get("SUPABASE_SECRET_KEYS");
    let serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (secretKeysRaw) {
      try {
        const secretKeys = JSON.parse(secretKeysRaw);
        serviceKey = secretKeys.default || secretKeys.service_role || serviceKey;
      } catch { console.error("SUPABASE_SECRET_KEYS is not valid JSON."); }
    }
    if (!supabaseUrl || !serviceKey) return json({ error: "Supabase Storage credentials are missing from Edge Function secrets." }, 500);
    const upload = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey, "Content-Type": contentType, "x-upsert": "true" },
      body: bytes,
      signal: AbortSignal.timeout(30000),
    });
    if (!upload.ok) {
      const detail = (await upload.text()).slice(0, 400);
      return json({ error: `Storage rejected the student photo (HTTP ${upload.status}): ${detail}` }, 502);
    }
    return json({ photoURL: `${supabaseUrl}/storage/v1/object/public/${BUCKET}/${path}`, photoPath: path, uid }, 200);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Student photo upload failed.";
    return json({ error: message }, 401);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

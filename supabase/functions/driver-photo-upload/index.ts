import { createRemoteJWKSet, jwtVerify } from "https://deno.land/x/jose@v5.9.6/index.ts";

const PROJECT_ID = "student-movement-tracker";
const BUCKET = "driver-photos";
const JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-file-name",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const authHeader = req.headers.get("Authorization") || "";
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) return json({ error: "A signed-in Firebase driver session is required." }, 401);
    const firebaseToken = match[1];
    const { payload } = await jwtVerify(firebaseToken, JWKS, {
      issuer: `https://securetoken.google.com/${PROJECT_ID}`,
      audience: PROJECT_ID,
    });
    const uid = String(payload.sub || "");
    if (!uid) return json({ error: "Invalid Firebase user." }, 401);

    const profileResponse = await fetch(
      `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/users/${uid}`,
      { headers: { Authorization: `Bearer ${firebaseToken}` }, signal: AbortSignal.timeout(12000) },
    );
    if (!profileResponse.ok) {
      const detail = (await profileResponse.text()).slice(0, 250);
      if (profileResponse.status === 429) {
        return json({
          error: "Firebase Firestore has reached its request quota. The photo was not uploaded. This is a Firebase project limit, not a problem with the image. Wait for the quota to reset or have the Firebase project owner enable billing/increase the quota, then retry.",
          code: "FIRESTORE_QUOTA_EXCEEDED",
          retryable: true,
        }, 429, { "Retry-After": "300" });
      }
      const status = profileResponse.status >= 500 ? 503 : 403;
      return json({ error: `Driver profile verification failed (Firestore ${profileResponse.status}): ${detail || "Check the users profile and Firestore access."}` }, status);
    }
    const profile = await profileResponse.json();
    if (profile.fields?.role?.stringValue !== "driver" || profile.fields?.active?.booleanValue === false) {
      return json({ error: "Only active driver accounts may upload a driver photograph. Check that users/{uid}.role is driver and active is not false." }, 403);
    }

    const contentType = req.headers.get("Content-Type") || "";
    if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
      return json({ error: "Only JPG, PNG or WEBP images are accepted." }, 415);
    }
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (!bytes.length || bytes.length > 5 * 1024 * 1024) {
      return json({ error: "Image must be between 1 byte and 5 MB." }, 413);
    }

    const ext = contentType === "image/jpeg" ? "jpg" : contentType.split("/")[1];
    const safeName = (req.headers.get("x-file-name") || "profile")
      .replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
    const path = `${uid}/${Date.now()}-${crypto.randomUUID()}-${safeName.replace(/\.[^.]+$/, "")}.${ext}`;
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const secretKeysRaw = Deno.env.get("SUPABASE_SECRET_KEYS");
    let serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (secretKeysRaw) {
      try {
        const secretKeys = JSON.parse(secretKeysRaw);
        serviceKey = secretKeys.default || secretKeys.service_role || serviceKey;
      } catch {
        console.error("SUPABASE_SECRET_KEYS is present but is not valid JSON.");
      }
    }
    if (!supabaseUrl || !serviceKey) return json({ error: "Supabase Storage credentials are missing from the Edge Function secrets." }, 500);

    const upload = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serviceKey}`,
        apikey: serviceKey,
        "Content-Type": contentType,
        "x-upsert": "true",
      },
      body: bytes,
      signal: AbortSignal.timeout(30000),
    });
    if (!upload.ok) {
      const detail = (await upload.text()).slice(0, 400);
      console.error("Driver photo Storage upload failed:", upload.status, detail);
      return json({ error: `Storage rejected the photo (HTTP ${upload.status}): ${detail || "No further details returned."}` }, 502);
    }

    const photoURL = `${supabaseUrl}/storage/v1/object/public/${BUCKET}/${path}`;
    return json({ photoURL, photoPath: path }, 200);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Photo upload failed.";
    console.error("Driver photo upload error:", message);
    const timedOut = message.toLowerCase().includes("timeout") || message.toLowerCase().includes("aborted");
    return json({ error: timedOut ? "The photo service timed out. Check your connection and try again." : message }, timedOut ? 504 : 401);
  }
});

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, ...extraHeaders, "Content-Type": "application/json" },
  });
}
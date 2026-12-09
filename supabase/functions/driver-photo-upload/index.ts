import { createRemoteJWKSet, jwtVerify } from "https://deno.land/x/jose@v5.9.6/index.ts";

const PROJECT_ID = "student-movement-tracker";
const BUCKET = "driver-photos";
const JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-file-name",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const auth = req.headers.get("Authorization") || "";
    const match = auth.match(/^Bearer\s+(.+)$/i);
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
      { headers: { Authorization: `Bearer ${firebaseToken}` } },
    );
    if (!profileResponse.ok) return json({ error: "Could not verify your driver profile in Firestore." }, 403);
    const profile = await profileResponse.json();
    if (profile.fields?.role?.stringValue !== "driver" || profile.fields?.active?.booleanValue === false) {
      return json({ error: "Only active driver accounts may upload a driver photograph." }, 403);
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
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) return json({ error: "Supabase upload service is not configured." }, 500);

    const upload = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serviceKey}`,
        apikey: serviceKey,
        "Content-Type": contentType,
        "x-upsert": "true",
      },
      body: bytes,
    });
    if (!upload.ok) {
      const detail = await upload.text();
      return json({ error: "Supabase Storage upload failed: " + detail.slice(0, 400) }, 502);
    }

    const photoURL = `${supabaseUrl}/storage/v1/object/public/${BUCKET}/${path}`;
    return json({ photoURL, photoPath: path }, 200);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Photo upload failed." }, 401);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

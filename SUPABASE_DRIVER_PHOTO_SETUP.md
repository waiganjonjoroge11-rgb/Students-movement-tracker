# Supabase driver photo upload setup

This repo keeps Firebase Authentication and Firestore. Supabase Storage is used only for driver profile image files. Drivers authenticate with Firebase; the Edge Function verifies the Firebase ID token and checks that the matching Firestore `users/{uid}` profile has role `driver` and is active before it uploads anything.

## One-time Supabase setup

1. In Supabase project `apjnbjctqppzjvvkjcew`, open Storage and create a bucket named `driver-photos`.
2. Set the bucket to **Public** so the existing Firebase-authenticated parent portal can display photo URLs. Do not enable public uploads.
3. In Project Settings → API Keys, copy the **Publishable key** and put it in `driver/supabase-config.js` as `publishableKey`. This is a public browser key; never put the service-role key in this file.
4. In Edge Function secrets, ensure `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are set. Supabase normally provides these as project environment variables; add them as secrets if they are not present.
5. Deploy the function in `supabase/functions/driver-photo-upload/index.ts` as `driver-photo-upload`. The function must have JWT verification disabled at the Supabase gateway because it verifies the Firebase ID token itself. Keep its own Firebase verification enabled.

## Security model

- Browser uploads go only to the Edge Function, never directly to Storage.
- The function verifies Google's Firebase token signature, issuer and audience.
- The function reads the caller's own Firestore user profile with that same Firebase token and permits only active `driver` accounts.
- Only the function's server-side service-role key can write to the bucket.
- The parent portal continues to read `driverPhotoURL` from Firestore movement and pickup snapshots. The driver page updates only the signed-in driver's own `photoURL` and `photoPath` fields.
- Never commit a Supabase service-role key, Firebase service-account key, or any private credential.

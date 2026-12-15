# Student Movement Tracker

Two separate web applications share the existing Firebase project **student-movement-tracker**.

- **Driver portal:** `driver/index.html` — sign-in, driver check-in/check-out, student pickup register (✓ picked up / ✗ absent), timestamped movement history, and opt-in GPS tracking.
- **Administrator portal:** `monitor/index.html` — administrator-only dashboard, student register, attendance, pickup history, daily/monthly CSV reports, print/PDF, and movement history.
- **Main landing page:** `public/index.html` at `https://student-movement-tracker.web.app/`, linking to both portals.
- **firebase.json:** three Hosting targets: `portal`, `driver`, and `monitor`.
- **firestore.rules:** role-based Firestore access rules.

## Setup before live use

1. Enable Email/Password under Firebase Authentication → Sign-in method.
2. Create each driver/admin account in Firebase Authentication.
3. Create `users/{AUTH_UID}` documents in Firestore, setting `role` to exactly `driver` or `admin`. Create the first admin document manually in the Firebase Console.
4. Keep the existing student collection named exactly `Students` (capital S). Student documents should include `name`; optional fields include `className`, `route`, and `parentContact`.
5. Review and publish `firestore.rules` in Firestore → Rules.
6. Confirm these Firebase Hosting site IDs exist: `student-movement-tracker` (main landing page), `student-movement-driver`, and `student-movement-admin`.
7. Add both Hosting domains to Firebase Authentication → Settings → Authorized domains.

## Data collections

- `users`: account roles.
- `Students`: student register.
- `attendance`: driver check-in/check-out events.
- `pickup_records`: append-only student pickup/absence records.
- `movement_history`: driver, student, and GPS events.

## Deployment

Add a valid `FIREBASE_SERVICE_ACCOUNT` repository secret in GitHub → Settings → Secrets and variables → Actions. The service account must have Firebase Hosting deployment permission in project `student-movement-tracker`.

Run **Deploy Firebase Hosting** from the GitHub Actions tab, or push a commit to `main`. The workflow maps the three existing Hosting site IDs to the `portal`, `driver`, and `monitor` targets and deploys all three websites.

If your Firebase Hosting site IDs differ, edit the IDs in `.github/workflows/firebase-deploy.yml` to match Firebase Console.

## GPS and privacy

GPS tracking requires HTTPS, browser location permission, and the driver page to remain open. Location points are saved only while the driver starts tracking. This is not background tracking after the browser is closed. Test with dummy student records before entering real children's personal information.

### CSV download

After the administrator signs in, the dashboard's **Download report CSV** button exports the currently selected daily or monthly report. The direct download route is `https://student-movement-admin.web.app/?download=csv`; it requires administrator sign-in and starts the CSV download after the report data loads.

Deployment note: the authenticated CSV shortcut is available at `https://student-movement-admin.web.app/?download=csv` after the corrected export script is deployed.


## School parent SMS (Africa's Talking)

The School Management portal already includes a parent SMS form and a callable Cloud Function named `sendSchoolParentSms`. The function checks that the sender is an active school-management account and that every selected parent belongs to the same school. It records provider responses in `parent_sms_logs`.

To enable live SMS without placing credentials in browser code:

1. In GitHub repository Settings → Secrets and variables → Actions, add the repository secret `AT_API_KEY` using the live API key from your Africa's Talking account.
2. In the same page under Variables, add `AT_USERNAME` using your live Africa's Talking username (not `sandbox`). If you have an approved sender ID, optionally add `AT_SENDER_ID`.
3. Confirm the existing `FIREBASE_SERVICE_ACCOUNT` repository secret is present and belongs to the `student-movement-tracker` Firebase project.
4. Push a commit to `main` or manually run **Deploy Firebase Hosting** in GitHub Actions. The SMS function deployment job will store `AT_API_KEY` in Firebase Secret Manager and deploy `sendSchoolParentSms`. If the Africa's Talking settings are not present, that job safely skips SMS deployment.

SMS delivery is chargeable and depends on Africa's Talking account approval, available balance, sender-ID approval (if used), and valid parent phone numbers. A provider acceptance response is not proof that a handset received the message.

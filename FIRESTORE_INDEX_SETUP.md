# Firestore index deployment permission

The driver portal uses four composite Firestore indexes so that queries remain restricted to the signed-in driver's own school and assigned records.

The repository includes these definitions in `firestore.indexes.json`:

- `Students`: `schoolId ASC`, `assignedDriverUid ASC`
- `Students`: `schoolId ASC`, `driverUid ASC` (legacy assignments)
- `transport_services`: `schoolId ASC`, `driverUid ASC`
- `movement_history`: `driverUid ASC`, `schoolId ASC`

## One-time Google Cloud permission

The GitHub Actions service account can deploy Hosting and Firestore rules, but the latest index deployment returned HTTP 403 because it cannot create Firestore indexes.

In Google Cloud Console:

1. Open [IAM for this Firebase project](https://console.cloud.google.com/iam-admin/iam?project=student-movement-tracker).
2. Find `firebase-adminsdk-fbsvc@student-movement-tracker.iam.gserviceaccount.com`.
3. Edit its access and add **Cloud Datastore Index Admin** (`roles/datastore.indexAdmin`).
4. Save the change.
5. Re-run the **Deploy Firebase Hosting** workflow in GitHub Actions.

This role is needed only to create/manage indexes. Do not share or paste the service-account private key into chat.

## Why the compound indexes are required

The security rules intentionally restrict drivers to students and services assigned to their own account and school. The app must not replace these scoped queries with a broad school-wide student query, because that would expose other drivers' students. The indexes allow the secure compound queries to work without weakening school isolation.

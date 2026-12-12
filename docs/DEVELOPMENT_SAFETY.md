# Katha V2: development safety

This separate development repository is based on `topic-katha@081abd5`. The original production GitHub repository and Firebase project `katha-b3438` must stay untouched.

## Firebase test project

The web app and the manual uploader are configured for the **separate** Firebase project:

- Project ID: `katha-v2`
- Web API key: configured in `app.js` and `scripts/upload_to_firebase.py` (client configuration; not a service-account secret)
- Authentication: Email/Password must be enabled in the **new** project
- Firestore: create the `(default)` database in this new project

**Before uploading/editing Katha content:** Replace `YOUR_ADMIN_UID` in `firestore.rules` with the Firebase Authentication UID of the intended administrator, and publish those exact rules in the **new** Firebase project's Firestore Rules panel. The GitHub repository file does not automatically deploy to Firebase. Until the UID is set, the repository's Katha write rule deliberately denies writes. Personal study records live under `users/{uid}/studyData` and are accessible only to that user.

**Do not deploy** the old production hosting workflow or copy Firebase production credentials. There is no production deployment workflow in this repo. Do not run the bulk upload script until the new project and correct rules have been reviewed; it changes Firestore.

## Local development

```powershell
git clone https://github.com/SwamiNilkanthjivandasji/katha-v2.git "E:\coding\katha-v2"
cd 'E:\coding\katha-v2'
npm ci
npm test
```

GitHub Actions CI runs automated checks on pushes. A separate test hosting site and GitHub deployment credentials are **not configured** yet.

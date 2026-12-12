# Katha V2: development safety

This is a separate development copy of `topic-katha` at commit `081abd5`.

- Original production repository `SwamiNilkanthjivandasji/topic-katha` was not modified.
- Original production Firebase deploy workflow is **not copied**.
- Development app and upload script use placeholders `REPLACE_WITH_TEST_FIREBASE_PROJECT` and `REPLACE_WITH_TEST_FIREBASE_API_KEY`.
- **Create a separate Firebase test project before sign-in, uploading Katha content, editing cloud data, or deploying rules.** Never insert credentials from the original production project.
- For the local clone, run `git clone https://github.com/SwamiNilkanthjivandasji/katha-v2.git "E:\\coding\\katha-v2"`.
- Run `npm ci`, then `npm test`. No Firebase deployment occurs when committing.

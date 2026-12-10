# Recorder Android SRT test update

Refs innosage-llc/innosage-hub#520. The SRT test APK used Android version code 10. The Founder’s existing test installation is version code 59, so Android rejected an in-place update. Its signing certificate matches the prior verification APK.

Raise the shared Android version code to 62 and retain it in both internal voice-profile build configurations. Verify the resulting installable APK and retain the existing voice model, service configuration, app identity, and signer for the test audience.

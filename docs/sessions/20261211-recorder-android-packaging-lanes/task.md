# Recorder Android build identity

Separate Staging PR/main verification packages by commit without changing the
store identity or the existing release signing flow.

- Build Android Debug APKs with embedded JS for the exact named commit.
- Reject dirty sources, non-main releases, production overrides in test packages,
  incorrect signatures, downgrades and different promotion artifacts.
- Keep store publication and the temporary camera verification build out of scope.

See the [user workflow](../../../examples/ai-recorder/docs/android-packaging.md).

# Recover an iPhone recording after an interrupted Stop

Refs #167 and #170.

Ordinary iPhone recordings now use an app-owned document directory with a
unique stable filename. An explicit Stop marks the file for recovery before
stopping the native recorder. The next launch publishes a playable finalized
file at most once and preserves pending data if validation or the move fails.
Enrollment recordings retain their separate temporary path.

Local typecheck and 174 offline tests passed, including supervised Stop
ordering and journal recovery with in-memory filesystem and duration fixtures.
A single owned physical iPhone with the exact signed candidate is required for
interruption, audible recording and playback verification.

Exact repair adds an iOS-native duration check restricted to owned pending
recordings in ExpoAudio. The normal upload path still validates Library files
only. The repaired source passed 178 offline tests. A native Release simulator
fixture copied the marked playable file byte-for-byte exactly once, left an
unmarked recording alone and retained a marked malformed source for recovery.

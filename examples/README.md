# Public projects and reusable examples

This is an **index**, not a mirror. The original project README, code, versions, license, tests and issue tracker remain the source of truth.

| Project | What you can try | Canonical source | Notes |
| --- | --- | --- | --- |
| **AI Recorder** | Android screen-lock and background recording, with offline M4A playback | [Runnable Expo sample](ai-recorder/README.md) | Android first; recordings stay on the device |
| **Mole Disk Watch** | Track macOS simulator and home Git growth with a read-only daily alert | [Runnable example and agent skill](mole-disk-watch/README.md) | Local macOS LaunchAgent and reports |
| **AI CMO Workbench (private-LAN lab)** | Expo Web/Android + Python single-process WAL + local Qwen + OpenAI CMO | [Isolated runnable example](ai-cmo-workbench/README.md) | Mac Studio/LAN only; APK first, iOS TODO; never commit real recordings/secrets |
| **is-clean-my-mac (P0 prototype)** | 官方 Mole 为主的中文编号审核、只读 worktree 清单 | [自包含示例](is-clean-my-mac/README.md) | 实机验收中；四源独立覆盖、占用不等于可回收 |
| **Tibo Reset Post Generator** | From Tibo post evidence to a real Chinese poster and caption | [Project and Web quick start](tibo-reset-post-generator/README.md) | Checks reset claims, timestamps and image-output limitations; no bundled third-party assets |
| **Draft Skills** | Install agent skills for Draft CLI page workflows | [Repository + installation](https://github.com/innosage-llc/draft-skills#readme) | Check the current skill version and CLI compatibility; a skill update does not automatically upgrade your runtime |
| **InnoSage DevTools** | Run browser-based QR, document, audio, image and video tools | [Live collection](https://innosage.co/tools) · [Repository](https://github.com/innosage-llc/innosage-tools) | Browser-first/local processing where supported; review upstream privacy notes and tool-specific constraints |
| **Issue → PR workflow** | Copy a bounded task prompt for a coding agent | [Workflow](../workflows/issue-to-pr/README.md) · [Prompt](../workflows/issue-to-pr/PROMPT.md) | A documentation template, **not** an installed agent or automation service |

## What we will add

A new example is useful when someone outside InnoSage can reproduce the outcome without knowing our private infrastructure. Each addition should include:

- The real problem and when to use the artifact.
- Prerequisites and a short start path.
- Verification that was **actually performed**, or an explicit "not tested" note.
- Limitations, security boundaries, and the original canonical source.

If the artifact belongs to an existing upstream repository, link to it instead of copying and maintaining a second version.

[Publication and contribution rules](../CONTRIBUTING.md)

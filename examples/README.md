# Public projects and reusable examples

This is an **index**, not a mirror. The original project README, code, versions, license, tests and issue tracker remain the source of truth.

| Project | What you can try | Canonical source | Notes |
| --- | --- | --- | --- |
| **X monitor with a token budget** | Replay 96 checks, verify replies and see what happens at a token cap | [Run locally](x-monitor-budget/README.md) · [中文实验教程](x-monitor-budget/README.zh-CN.md) | Python 3.10+, macOS or Linux. Offline demo with synthetic data |
| **Road Atlas** | Try a fictional crossing, process a local dashcam recording and add GPS later | [Try online](https://road-atlas-pilot.innosage-draft.workers.dev/#tour) · [Start with your agent](road-atlas/README.md) · [Offline ZIP](road-atlas/sample/first-drive.zip) | Open replay and compatibility feedback, invited map contributions |
| **Paper Street · 纸上街巷** | Fold a breakfast stall out of a photo, print the card or export a five-second vertical film | [Open the example](paper-street/README.md) | Original three-layer artwork, local photos, A4 PDF and MP4 |
| **Double Exposure · 山眠** | Rotate a bronze sculpture until the seated cat becomes the Chinese character 山 | [Open the optical bench](double-exposure/README.md) | Verified solid, STL, A4 lighting guide and original eight-second film |
| **AI Recorder** | Android screen-lock and background recording, with offline M4A playback | [Runnable Expo sample](ai-recorder/README.md) | Android first; recordings stay on the device |
| **is-clean-my-mac** | Rank the largest folders, preview cleanup, and watch for simulator and home Git growth | [Runnable example and agent skill](is-clean-my-mac/README.md) | Local reports and optional daily alerts |
| **Penpot Studio** | Practice design judgment with an agent across apps, PDF layouts and editorial images | [Example and Codex skill](is-penpot-studio/README.md) · [简体中文](is-penpot-studio/README.zh-CN.md) | Includes an offline Recorder exercise. Live design uses the official Penpot AI Kit. |
| **Photo Curator Mobile** | Pair an iPhone with your own server, compare weekend picks and share local photos and clips | [Run the demo](photo-curator-mobile/README.md) | Synthetic replay works offline. Live review uses a server-owned OpenAI API key. |
| **Photo Curator v2** | Compare similar photos, replay Live Photos and find video highlights | [Get started](is-photo-curator-v2/README.md) · [简体中文](is-photo-curator-v2/README.zh-CN.md) | Recommended for macOS and Windows; does not move originals by default |
| **Photo Curator v1** *(Maintenance only)* | Finish or undo a folder already started in the old workbench | [Legacy instructions](is-photo-curator/README.md) · [简体中文](is-photo-curator/README.zh-CN.md) | New users should start with [Photo Curator v2](is-photo-curator-v2/README.md) |
| **Agent Workbench** | Paste the [install prompt](#agent-workbench) into Codex, then send `$agent-workbench` from any folder | [English and 中文](agent-workbench/README.md) | One native Codex chat in the terminal and browser. macOS and Node.js 22+. |
| **AI CMO Workbench (private-LAN lab)** | Expo Web/Android + Python single-process WAL + local Qwen + OpenAI CMO | [Isolated runnable example](ai-cmo-workbench/README.md) | Mac Studio/LAN only; APK first, iOS TODO; never commit real recordings/secrets |
| **Tibo Reset Post Generator** | From Tibo post evidence to a real Chinese poster and caption | [Project and Web quick start](tibo-reset-post-generator/README.md) | Checks reset claims, timestamps and image-output limitations; no bundled third-party assets |
| **Draft Skills** | Install agent skills for Draft CLI page workflows | [Repository + installation](https://github.com/innosage-llc/draft-skills#readme) | Check the current skill version and CLI compatibility; a skill update does not automatically upgrade your runtime |
| **InnoSage DevTools** | Run browser-based QR, document, audio, image and video tools | [Live collection](https://innosage.co/tools) · [Repository](https://github.com/innosage-llc/innosage-tools) | Browser-first/local processing where supported; review upstream privacy notes and tool-specific constraints |
| **Issue → PR workflow** | Copy a bounded task prompt for a coding agent | [Workflow](../workflows/issue-to-pr/README.md) · [Prompt](../workflows/issue-to-pr/PROMPT.md) | A documentation template, **not** an installed agent or automation service |

[Download both finished vertical posts and their covers, or reproduce the edits](../workflows/fold-and-light-reels/README.md).

## Agent Workbench

在本地 Codex CLI 里发送这一句。[English prompt and setup guide](agent-workbench/README.md)

~~~text
请按这份指南安装并验证 Agent Workbench，然后用中文告诉我如何使用。 https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/agent-workbench/llm.txt
~~~

在任意目录的原生 Codex CLI 中发送 `$agent-workbench`，按提示确认一次授权。需要已登录、启用本地后台服务的 Codex 和 Node.js 22+。

## What we will add

A new example is useful when someone outside InnoSage can reproduce the outcome without knowing our private infrastructure. Each addition should include:

- The real problem and when to use the artifact.
- Prerequisites and a short start path.
- Verification that was **actually performed**, or an explicit "not tested" note.
- Limitations, security boundaries, and the original canonical source.

If the artifact belongs to an existing upstream repository, link to it instead of copying and maintaining a second version.

[Publication and contribution rules](../CONTRIBUTING.md)

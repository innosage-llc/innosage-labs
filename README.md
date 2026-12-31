# InnoSage Labs

**Built in practice. Shared for reuse.**

InnoSage Labs is a public collection of small tools, agent workflows, and engineering examples distilled from real work at [InnoSage](https://innosage.co). The goal is simple: **find something useful, try it, and adapt it to your own project.**

实战沉淀，开放复用。这里分享我们实际开发中形成的工具、工作流和工程经验。

## Start here

| Artifact | When it helps | Try / read |
| --- | --- | --- |
| **X monitor with a token budget** | Verify public posts, test a daily cap and retry safely after failed delivery | [Offline demo](examples/x-monitor-budget/README.md) · [中文实验教程](examples/x-monitor-budget/README.zh-CN.md) |
| **Road Atlas** | Build a private 3D replay from a dashcam and contribute a reviewed view to an invited map | [Live tour](https://road-atlas-pilot.innosage-draft.workers.dev/#tour) · [Agent prompt](examples/road-atlas/README.md) · [Model a clip](examples/road-atlas/MODEL.md) · [中文](examples/road-atlas/README.zh-CN.md) |
| **Agent Workbench** | Send one [install prompt](examples/agent-workbench/README.md) to Codex, then use `$agent-workbench` in a native CLI chat | [Install and verify · 中文](examples/agent-workbench/README.md) |
| **AI CMO Workbench (LAN-only lab)** | Android capture → local Mac Qwen → OpenAI Intake → CMO → XHS review; requires private credentials, **not a hosted web tool** | [Isolated demo source](examples/ai-cmo-workbench/README.md) |
| **is-clean-my-mac** | Check Mac health, plan safe recovery, monitor disk space and release disposable build output | [Set up with your agent](examples/is-clean-my-mac/README.md) |
| **Penpot Studio** | Compare designs with your agent, build from a chosen board and check the result | [Try it with Codex](examples/is-penpot-studio/README.md) · [简体中文](examples/is-penpot-studio/README.zh-CN.md) |
| **Photo Curator v2** | Compare similar photos, replay Live Photos and find video highlights. Originals stay in place by default. | [Get started](examples/is-photo-curator-v2/README.md) · [简体中文](examples/is-photo-curator-v2/README.zh-CN.md) · [Legacy v1 (maintenance only)](examples/is-photo-curator/README.md) |
| **Tibo Reset Post Generator** | Turn a sourced reset update into a genuine 3:4 Chinese poster + caption | [Try the Web-first project](examples/tibo-reset-post-generator/README.md) |
| **Issue → PR workflow** | Give a coding agent a bounded task and demand a reviewable, evidence-backed PR | [Workflow + copy/paste prompt](workflows/issue-to-pr/README.md) |
| **Draft Skills** | Work with Draft pages from supported agent/CLI environments | [Install and compatibility guide](https://github.com/innosage-llc/draft-skills#readme) |
| **InnoSage DevTools** | Use local-first browser tools for PDF, audio, video, images, and QR codes | [Live tools](https://innosage.co/tools) · [Source](https://github.com/innosage-llc/innosage-tools) |

[More examples and source links](examples/README.md)

## What belongs here?

- **Skills and workflows** with clear prerequisites, concrete steps, and failure paths.
- **Small examples** that someone else can understand and reproduce.
- **Lessons from shipping** that distinguish observed behavior from a proposed pattern.

We prioritize things that were useful in a real project—not generic prompt collections. A text workflow here is a **template**, not a deployed automation or a guarantee that any agent will execute it correctly.

## How this repository works

1. Discover a small reusable artifact here.
2. Follow its **canonical source** when a project already lives elsewhere.
3. Check the stated prerequisites, limitations, and verification steps.
4. Adapt it to your environment; report issues or improvements with reproducible evidence.

Labs is a **curated entry point, not a mirror**. Draft Skills and InnoSage DevTools remain maintained in their own repositories. Their code, releases, requirements, and bug reports belong upstream.

## Trust and contribution

Every contribution should state **what it does, how to try it, what was actually verified, and what is not guaranteed**. Do not include credentials, private user data, sensitive transcripts, internal-only infrastructure details, or unreviewed private source code.

See [Contributing and publication safety](CONTRIBUTING.md). Our original code and documentation in this repository are licensed under [MIT](LICENSE). **Embedded third-party logos, likenesses or other identity assets in an example image are not independently relicensed by MIT**; see each example's asset policy. Linked projects retain their own licenses and terms.

[Launch scope and acceptance criteria](https://github.com/innosage-llc/innosage-labs/issues/1)

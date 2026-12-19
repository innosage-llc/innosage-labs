# Penpot Studio

[English](README.md) · **简体中文**

**和 AI 一起练出自己的设计眼光。在 Penpot 上选好一版，再写代码。**

Penpot Studio 是我在 InnoSage 为独立开发者做的设计 Skill，基于官方的 [Penpot AI Kit](https://github.com/penpot/penpot-ai-kit#readme)。把两版设计摆在同一张无限画布上，你先选，再听 Agent 分析取舍。把理由留在选中的画板旁，下次开新对话，编程 Agent 就能按稿实现，再把运行截图和设计稿放在一起对照。

## 如何使用

把下面这句话复制给能在本机运行命令的 Codex。首次安装和以后更新都用同一句。

```text
请按 https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-penpot-studio/llms.txt 安装或更新 Penpot Studio 和全部必需依赖，验证后直接在当前对话显示中文菜单。
```

Codex 会先说明需要改动什么，按官方流程配置 Penpot AI Kit，再从装好的 Skill 读出菜单。Studio 只通过**远程 Penpot MCP** 操作画布。首次连接时，按 Codex 的提示登录并授权。还没连上也可以先选 **1** 或 **10**。

1. 用录音案例练眼力
2. 并排比较两个设计方案
3. 继续迭代已有设计
4. 按选定的设计稿写代码
5. 对照设计稿检查实际效果
6. 更新 Penpot Studio 和全部必需依赖
7. 查看 Penpot 连接
8. 将 iOS 应用界面快照导入 Penpot
9. 将 Android 应用界面快照导入 Penpot
10. 用 Field Notes 学习快照与设计提案
11. 设计应用或功能
12. 将测试数据驱动的网页应用状态导入 Penpot

回复编号就能开始。以后输入 `$is-penpot-studio` 可以再次打开菜单，也可以直接说「用 Penpot Studio 给这份月报做两个版式」。如果 [Codex 的 Skill 列表](https://developers.openai.com/codex/skills/)里还没出现它，请重启 Codex。

上面的提示词使用 `main` 分支。试用待合并的版本或本地副本时，把 GitHub 目录链接或本地路径发给 Codex，告诉它「按这个版本的 [llms.txt](llms.txt) 安装或更新，完成后显示中文菜单」。

## 设计应用或功能

选择 **11**，从需求开始设计新应用或功能，也可以把已有应用做成可编辑的 Penpot 设计稿。说明用户要完成的主要任务、目标平台和现有资料。新建设计文件时，请连接目标 Penpot 项目。已有应用可以提供具体界面、代码或 Storybook。[应用设计流程](skill/is-penpot-studio/references/app-design.md)

想从空项目开始，可以试试 [Field Notes 的第一个功能](skill/is-penpot-studio/references/first-feature.md)。

## 捕捉当前应用界面

选择 **8**，或直接说 **用 Penpot Studio 从 iOS 最新 main 捕捉收件箱空态、有内容和离线重试三个状态。** 可以在装有 Xcode 的 Mac 上运行模拟器版本，也可以提供经过验证的模拟器截图和构建信息。Studio 将 **iOS · Latest main** 链接放在文件索引中，之后原地刷新快照。设计提案放在对应的功能页。[快照指南与 Recorder 示例](skill/is-penpot-studio/references/ios-snapshot.md)

选择 **9**，或直接说 **用 Penpot Studio 捕捉 Android 最新 main 的录制、空资料库和播放界面。** 在专用 Android 模拟器运行当前构建，也可以提供已验证的截图和构建信息。Studio 在同一文件中链接 **Android · Latest main**，以后原地刷新。[Android 快照指南与 Recorder 示例](skill/is-penpot-studio/references/android-snapshot.md)

选择 **12**，用合成测试数据驱动真实浏览器，按状态抓取界面，发布到 **Web · Latest main**，后续原地更新同一画板。审查时区分实测、故障重放和未覆盖的状态；动效使用带时间点的截图，并单独核对减少动态效果的表现。[网页快照指南](skill/is-penpot-studio/references/web-snapshot.md)。

选择 **10**，看看新应用文件如何处理快照刷新和设计提案。[Field Notes 使用示例](skill/is-penpot-studio/references/field-notes.md)

可以用两个不同的构建版本练习创建和刷新同一页面。[Field Notes SwiftUI 验证示例](verification/README.md)

## 我为什么做这个 Skill

我是 InnoSage 的创始人。做 App、给 PDF 定版式、给文章配图，我每天都在和 AI Agent 一起工作。

一个人做产品，我既要提需求，也要审稿。说「我喜欢这一版」很容易。我想练的是再往前走一步，讲清楚这一版到底帮用户解决了什么。

所以每次说「就用这版」，我都希望在设计稿旁边多留一句理由。下一个 Agent 能接着做，我也能回头看，哪些判断经得起使用，哪些只是当时看着顺眼。

我把在 InnoSage 积累的这些做法整理成了 `$is-penpot-studio`。如果你已经在用 AI 写代码，也想练出自己的设计判断力，可以从下面这个小问题开始。

## 刚才那条录音，存到哪儿了？

这是 InnoSage 的 AI Recorder 在 Android 上的一次真实迭代。先看看这三张图。每一张里，你的目光最先落在哪里？

| 改动前 | 点「在资料库中查看」后 | 5 秒后 |
| --- | --- | --- |
| <img src="https://raw.githubusercontent.com/innosage-llc/innosage-labs/6ac49f44847fd1f9508e7feb14a7f15975eb1f5c/examples/ai-recorder/docs/library-handoff/before/05-library.png" width="210" alt="旧版把导入音频做成了横跨整行的紫色按钮"> | <img src="https://raw.githubusercontent.com/innosage-llc/innosage-labs/6ac49f44847fd1f9508e7feb14a7f15975eb1f5c/examples/ai-recorder/docs/library-handoff/after/05-highlight.png" width="210" alt="刚保存的录音有文字标记和紫色轮廓，播放按钮保持待命"> | <img src="https://raw.githubusercontent.com/innosage-llc/innosage-labs/6ac49f44847fd1f9508e7feb14a7f15975eb1f5c/examples/ai-recorder/docs/library-handoff/after/05-library.png" width="210" alt="临时提示已经消失，刚保存的录音还在原处"> |

原来最显眼的是「导入音频」。可刚录完一场会，我最想确认的是「刚才那条录下来了吗？」

改版后，点 **View in Library** 会定位到刚保存的那条录音。五秒后，提示文字和边框消失，录音留在原位。什么时候播放，由用户决定。

**值得带到下一个项目的经验，是根据用户刚做完的事，决定下一秒什么最显眼。** 如果资料库还是空的，「导入音频」反而可能值得放在第一位。

[查看原始截图、代码版本和验证记录](https://github.com/innosage-llc/innosage-labs/blob/6ac49f44847fd1f9508e7feb14a7f15975eb1f5c/examples/ai-recorder/docs/library-handoff/README.md)。截图来自当时的 Android 测试，录音条目随测试增加。

## 把这套方法用在自己的项目里

1. **先自己选，再听 Agent 的理由。** 把同一个任务的两种方案摆在一起。各自选一版，再看它方便了谁，又让哪件事多了一步。你可以两版都不要。
2. **让代码有一份明确的设计稿。** 在选中的画板旁写下适用平台、关键状态和选择理由。把画板链接交给编程 Agent，让它按这一版实现。
3. **把实际效果放回画布。** 并排看设计稿和运行截图，再亲手走一遍关键操作。有差异时，判断该修正代码，还是把实际用起来更好的做法更新到设计稿里。
4. **让下一次少走弯路。** 留下一个例子、一句理由和一个例外。下次开新对话，把这页交给 Agent，请它判断这条经验还适不适用。

给 PDF 选版式时，也可以把封面、普通正文和内容最密的一页并排放，看看同一套字号和留白能不能撑住三种内容。给文章选配图，就把候选图缩到手机信息流里的大小，再看一眼，哪张还看得出主题？

## 换个场景试试

在 Penpot 打开一个空白文件，选 **2**，试试下面这段话。你不需要访问 InnoSage 的设计文件。

> 我在做一个 PDF 导出工具。用户导出成功后，常常找不到刚生成的文件。请用同一份内容在 Penpot 上并排画两个方案。一版方便马上打开文件，另一版方便连续导出多份。等我选了，再说你的推荐和理由。先别写代码。

选好后，如果手边有能运行的项目，可以接着试。

> 在选中的画板旁记下我的理由。按这个方案实现，拿实际运行的截图和设计稿对照。再试一次导出失败的情况，看看用户能不能找到重试入口。如果没法运行，请标明哪些地方还没验证。

再想想，保存成功的提示可以淡出，需要用户处理的错误也该淡出吗？

## 依赖和使用范围

Penpot Studio 由 InnoSage 维护。安装流程会检查 Git、Node.js 22 或更高版本和官方 [Penpot AI Kit](https://github.com/penpot/penpot-ai-kit#readme)，把 Skill 安装到当前用户的 `~/.agents/skills/is-penpot-studio/`。选 **6** 会按同一份指南检查和更新所需组件。

在你想用的每个 [Penpot 标签页](https://help.penpot.app/mcp/#working-with-multiple-files)里选择 **MCP → 连接**。团队首页、项目文件夹和设计文件都可以同时连接。Studio 只使用[远程 MCP](https://help.penpot.app/mcp/#remote-mcp-in-3-steps)。选 **7** 可以只读查看每个标签页能访问什么。

也可以直接说「列出录音项目里的文件」或「对比已打开的录音页和资料库」。Studio 会按名称匹配，有多个可能的目标时才请你选择。如果某个标签页已休眠，切回那个标签页再试一次。

按稿写代码需要能访问相应项目，实测需要能运行它。PDF 版式和文章配图可以先在画布上定方向，最终效果要用实际导出的文件或图片来检验。

官方工具包提供[从需求画出界面](https://github.com/penpot/penpot-ai-kit/blob/main/workflows/brief-to-screen/README.md)、[设计交接](https://github.com/penpot/penpot-ai-kit/blob/main/skills/penpot-document-handoff/SKILL.md)和[对照代码检查差异](https://github.com/penpot/penpot-ai-kit/blob/main/skills/penpot-design-to-code-review/SKILL.md)等能力。

我会把在 InnoSage 项目里反复用得上的做法陆续补进这个 Skill。每条都带着一个真实问题、一组对照和一个例外，方便你判断哪些适合自己的产品。

## 如何验证

在本目录运行 `node --test`。测试使用模拟的 Penpot 标签页和临时用户目录，覆盖不同连接状态、首次安装、重复运行、版本更新、双语菜单和本地修改保护。遇到手动安装或修改过的版本，安装程序会停下，方便你和[示例中的 Skill](skill/is-penpot-studio/SKILL.md) 对照。

我们在 macOS 的临时目录中测试了 Penpot AI Kit 0.7.0 面向 Codex 的全局安装和项目安装，验证了打开的设计页可读，也实测了团队首页和项目文件夹同时连接的情况。要复现双标签页检查，分别连接这两个页面后选 **7**。结果应显示团队名称和项目文件数，两个标签页都应停留在原处。这一步只验证读取能力。

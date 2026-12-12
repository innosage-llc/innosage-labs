# Turn ten seconds into a private 3D scene

[中文操作](#中文操作) · [Rotate a fictional grid](https://road-atlas-pilot.innosage-draft.workers.dev/#shape) · [Open a solved pair](https://road-atlas-pilot.innosage-draft.workers.dev/#open) · [Invitations](INVITE.md)

You can try this without an account. Start with a clear moving shot of a public place. The private page opens on a split view of the silent clip and its estimated color points. Drag the divider. Choose **Fly out ↗**, orbit, then press **C** to return. **3D preview ↗** shows what a member could see after two reviews. Nothing is published by these commands.

## Set up once

Work from [this example](README.md#run-your-own-copy) with Node 24, Python 3.12, FFmpeg and ffprobe available on the command path. FFmpeg needs libx264 and v360 for panoramas. The CPU solver was exercised on Apple silicon. Other systems need compatible Python wheels and have not been validated. Use desktop Chrome with WebGL. Without WebGL the private viewer falls back to the relative route.

```sh
node tools/first-drive.js --check
python3.12 -m venv .local/solve-venv
.local/solve-venv/bin/python -m pip install -r tools/model-requirements.txt
npm run check:model
```

The last command makes a temporary fictional boulevard, reconstructs its rear video, checks the withheld frames, tests pairing and rejects a stationary clip. It cleans up the test directory. No private file is needed. A local agent can use an existing environment by setting `ATLAS_PYTHON` to the Python executable's absolute path.

## Choose one moment

Keep originals outside the checkout. Choose one command below and substitute local paths. `--at` means elapsed seconds in the original. Pick at least five seconds from either end and avoid cuts. The default moment is five seconds.

| Input | Command |
| --- | --- |
| One exported rear view | `npm run model -- "/path/rear.mp4" --at 42` |
| Stitched 2:1 equirectangular panorama | `npm run model -- "/path/stitched.mp4" --panorama --yaw 180 --at 42` |
| Four original files registered together | `npm run model -- "/path/rear.mp4" --also "/path/front.mp4" --also "/path/left.mp4" --also "/path/right.mp4" --at 42` |

The first file supplies the geometry. Use `--also` once per other view in the **same set** selected in Add drive. Only sampled bytes from these files contribute to a local matching fingerprint. Mixing in another clip, re-encoding one or leaving one out changes that fingerprint. With a panorama, choose a single direction in degrees between −180 and 180. Zero is the center of the stitched export. Verify which way it faces. Stitch dual fisheye or proprietary footage in your camera software first. A 2:1 aspect ratio alone cannot prove stitching.

Open the printed **Private model.html** in desktop Chrome. It embeds your video and model for offline viewing. You can also select **Scene.mp4** and **Scene.roadatlas** together in Open footage. Keep the entire generated folder private. The clip may show faces, plates, reflections or a timestamp. No automated visual redaction is performed.

## Decide if it worked

- Scrub the ten seconds and compare a stationary edge, pole or facade on both sides of the divider. Check several depths. Ghosts, moving cars, thin details, distant surfaces and dark frames can break alignment. Empty space means missing evidence. Rotation does not reveal unseen surfaces.
- Read **quality.json** in the output folder. The solver samples 60 views at 6 Hz. It needs at least 48 registered views, limited gaps and at least 350 consistent landmarks. Between fitted views it checks tracked features in withheld frames against interpolated camera projections. At least six frame checks must pass coverage, with median frame error at most 4 pixels and 90th percentile at most 8 pixels at the processed resolution. This measures consistency with the same video. It cannot establish true distances, location or accuracy on a different camera.
- With poor motion or too few matches, try a steadier daylight section with textured buildings. If you know the horizontal field of view of an ordinary camera, add `--fov 95` with its actual value. Use a landscape export at least 360 pixels high, or a stitched panorama at least 1920 pixels wide. If solving fails, [replay and bookmark](FIRST-DRIVE.md) still work independently.
- Local geometry uses arbitrary scale. No speed, GPS or true heading is inferred. Add GPS later to the original visit. To display GPS on the ten-second clip, use its own start time or shift relative fixes by the negative of `startSeconds`. The GPS layer does not register the point cloud to the Earth.

## Offer only a coarse grid

1. In the [shared pilot](https://road-atlas-pilot.innosage-draft.workers.dev/#join), register the **original** set, not the short preview. Save the same moment, add a location or choose the exact existing place and submit an authorized report. Wait for another reviewer to approve it. The report and brightness profile have their own CC BY 4.0 terms.
2. Open **My drives → Add 3D** on the approved report. Pick **Scene.atlas-shape.json** locally. If the grid is too sparse or dense, only the private result is available. The browser checks the capture set and time range. The source fingerprint and elapsed interval in this local file are excluded from the scene request. Do not email or commit the file.
3. Rotate the preview and consider whether the place is sensitive or misleading. Only proceed if you have permission. The separate checkbox authorizes the operator to store this grid, reviewers to inspect it and pilot members to view it after approval. **Submit 3D for review** sends the occupancy bits, visit ID, revision and grant. The grid has no colors, imagery, audio, camera path or coordinates. Shape and visit details can still identify a place. This workflow offers no redistribution or training rights to the grid.
4. A different reviewer checks the exact grid under **Review → Review 3D**. When uncertain, choose **Return and delete**. After approval, members can open **Explore 3D** on the visit, or compare dates and load independent views side by side. A place link requires sign-in. No alignment across visits is assumed.
5. Choose **My drives → 3D → Remove 3D** to remove the grid alone. Approving a changed report, taking down the report or withdrawing it also deletes its attached grid from active storage. Records have no automatic expiry. Ask the inviter privately about removal. Already opened views, copies and backups may persist. The JSON export excludes the grid and its handle.

## 中文操作

1. 在[项目目录](README.zh-CN.md#克隆到自己电脑)执行上方 **Set up once** 的四条命令。需要 Node 24、Python 3.12、FFmpeg 和 ffprobe。先用 `npm run check:model` 验证本机。无需注册或提供个人视频。
2. 在 **Choose one moment** 表格中选一种输入，用自己的本地路径替换示例路径。`--at 42` 表示原片第 42 秒，尽量让前后各留 5 秒。双鱼眼请先用相机软件拼接。2:1 全景每次只重建一个方向，`--yaw` 控制朝向。多路登记时把其余每路用 `--also` 列出，用于校验同一组原片。
3. 用桌面 Chrome 打开生成的 **Private model.html**，拖中线，点 **Fly out ↗** 飞出，再按 **C** 返回。对照路边静物判断漂移。稀疏点云没有真实尺度，空白处表示未知。失败可换光线好、有移动、无剪辑的片段。**3D preview ↗** 是可选的组内预览。整份 HTML 含视频，只留本机。
4. 想参与共建时，在[受邀站点](https://road-atlas-pilot.innosage-draft.workers.dev/#join)选相同原片和时刻，确认地点，提交有权分享的观察。GPS 可后补。观察获批后在 **My drives → Add 3D** 选本机的 **Scene.atlas-shape.json**。检查是否能辨认出敏感位置，单独授权后送审。服务只收到粗略网格、对应版本和授权，不会收到这个文件里的原片指纹和时间区间。登记观察时的指纹和时刻由服务另行保存。
5. 另一位审核者通过后，成员在该地点选择 **Explore 3D**，对照两次记录，也可贡献自己的一趟。网格仅限组内查看。公开复用许可只适用于获批的结构化观察和亮度摘要。可单独撤下模型，也可撤回整条观察。记录不自动过期，已打开或保存的副本无法追回。删除问题私下联系邀请人。

## Local agent prompt

> Read README.md and MODEL.md in examples/road-atlas. Run the fictional solver check first. Use only the recording and elapsed moment I choose. Keep all private files local. Give me the path to Private model.html, check whether its video matches its model and explain the quality report and optional member preview. If the solve fails, explain how to select a better moment. Do not publish, sign in, submit, upload, paste logs or commit media. Stop before sharing.

Cloud-backed assistants may receive tool output and paths. Use the manual commands yourself if those details are sensitive.

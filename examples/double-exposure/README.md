# 山眠 · 一物两影

一盏灯下，墙上坐着一只尾巴微卷的猫。把桌上的物件顺时针转四分之一圈，猫耳朵分开、尾巴收进笔画，墙上留下一个「山」字。转到一半停住，还能看见两个轮廓相互错开的那一瞬。

![山眠的铸件与零度猫影](public/sample/cat.jpg)

[播放八秒揭晓，有原创敲击声](public/sample/double-exposure.mp4?raw=1) · [下载单件 STL](public/sample/mountain-cat.stl?raw=1) · [下载 A4 灯位定位纸](public/sample/light-bench.pdf?raw=1) · [45° 中间态](public/sample/turn.jpg) · [90° 山字](public/sample/mountain.jpg)

## 自己转一下

安装 Node.js 22.12 或更高版本，然后从仓库根目录运行以下命令。首次安装需要联网。打开终端显示的本地网址，后续交互和导出都在本机完成。

```sh
cd examples/double-exposure
npm ci
npm run dev
```

- 拖雕塑或角度滑杆。点 0°、45°、90° 可以精确停住。
- 把「平行日光」切到「近距台灯」。灯靠近以后，每个点的放大率由它到灯的距离决定，影子会变大，部分边缘也会错开。屏幕里的暗形来自当前三角网格的投影。
- 「播放八秒揭晓」同时转动实物视图与影子，结束时回到之前的角度。竖片导出会用选中的光源完整展示猫到山的过程。支持本地 AAC 编码时，MP4 包含原创合成敲击声；静音也能完整观看。
- 可以直接下载成品 STL 或原版影片。自定义影片导出需要支持 WebGL 2 和 H.264 WebCodecs 的浏览器。构建后打开 dist/index.html 也可离线体验，保留旁边的 sample 文件夹即可使用原版下载链接。

## 同一块实体怎样藏下两幅画

猫和「山」都由原创轮廓生成。把猫沿前后方向拉长，再把山字沿左右方向拉长，取两件实体的交集。三条厚薄不同的脊在底部连成一件。三个错位的圆窗只钻过各自所在的脊，转动时可以从斜面和孔里看到另一层。

src/targets.js 存着以毫米为单位的控制点和孔位。scripts/make-solid.mjs 使用 Manifold 生成闭合实体与 Z 向上的二进制 STL。构建时保留的三角网格用于浏览器展示；页面的 STL 下载用相同坐标重编码。展示台和刻度盘属于摄影布景，打印文件只包含雕塑。

**想改成自己的两幅画**，编辑 src/targets.js 里的两组轮廓。两幅画须在相同高度范围里每一行都有材料。若新轮廓出现分离的浮块，可调整笔画连接或撤掉相交的孔。重新生成后查看中间角度并核对误差。此例的尺寸和门槛测试对应原作，换设计时应相应更新预期。

```sh
npm run model
npm run measure
npm test
npm run build
npm run check:browser
npm run render
npm run guide
```

渲染和生成定位纸使用本地 Chrome。可指定 CHROME_BIN，或预先运行 npx playwright install chromium。npm run render -- --light lamp --out ./dist/desk-lamp 会生成近距灯版本。建模、校验和构建无需打印机。

## 打印和摆灯

1. 切片软件里按毫米导入，Z 朝上。原作外包尺寸 **55.4 × 46.7 × 60.0 mm**。底面已经放在 Z=0。哑光、不透光的材料有利于形成清楚的影子。横向圆窗和尾巴有悬垂，先查看切片预览，再按设备选择支撑。尖耳应保留原尺寸。
2. 定位纸用 A4 单面、实际尺寸 100% 打印。先量底部 50 mm 尺线，把雕塑的底部接触面与图中轮廓对齐。把白卡或描图纸竖在红色屏幕线上，屏与桌面垂直。
3. 试近距灯时，光源中心距转轴 350 mm，高出台面 30 mm；立屏距转轴 65 mm。用单颗小光源并关掉侧边大灯。要更接近数字平行光，把小光源沿同一轴线移远。从灯这一侧朝屏幕看，猫朝右。
4. 固定灯和屏，用手指把物件顺时针转 90°。先把屏调整到猫耳、鼻尖和尾巴都清楚，再开始录。

## 一只手怎么拍

| 时间 | 镜头 |
| --- | --- |
| 0–2 秒 | 对焦墙上的猫影。字幕「先猜一下，桌上是什么」。 |
| 2–5 秒 | 镜头往后退，露出开孔的实体。手指碰一下底边，保持灯不动。 |
| 5–8 秒 | 匀速转过 45°，让观众看见轮廓暂时散开，再转到 90°。 |
| 8–11 秒 | 手离开画面，让完整山字停一秒。结尾接物件特写，或展示 STL 和一比一定位纸。 |

## 实测

从交付的 STL 重新读取全部 3,134 个三角形。检查得 1 个连通体、0 条开边、0 个非流形边、0 处绕序冲突。以 0.2 mm 步长取 300 个水平截面，全部有材料且轮廓闭合。实体体积约 40.05 cm³，实际耗材取决于填充和支撑。

在 600 × 480、每毫米 6 像素的观测网格上，把 STL 三角面投到屏幕，再与独立栅格化的原始绘图比较。0° 猫和 90° 山字的交并比均为 1.000，各自缺失和多出的像素均为 0。45° 对猫为 0.5815，对山为 0.3844。测量采用平行光；台灯模式和实拍遵循各自的光距、屏距与扩散条件。

样片使用 H.264、720 × 1280、30 fps、240 帧，时长 8.000 秒，含原创 AAC 声轨。浏览器检查覆盖桌面、手机宽度、两个渲染区域、角度切换、台灯、舞台拖动、实际文件下载、影片寻帧和离线文件入口。实物打印和灯下拍摄留待首次打样。

**English.** Mountain Cat is a single 60 mm sculpture with two orthogonal shadows, a seated cat and the Chinese character for mountain. Inspect the cast, rotate the model, compare a distant and nearby light, or download the STL, alignment sheet and finished film. Both drawings, the cast model, procedural lighting and synthesized sound are original to this example.

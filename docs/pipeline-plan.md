# 2.5D 说话数字人：流程化方案与工作台重构计划

面向开发者。目标：用户选一张人物图（二次元立绘或真人照片），经过"自动检测 + 少量确认"，得到一个能被音频驱动开口、会眨眼、眼睛跟随鼠标、身体轻晃、能切换害羞/微笑的角色，并在桌面工作台里保存、对话、说话。

技术路线以 `public/watermelon.html` 中已验证的做法为准（两张图 + 眼睛三层 + 程序化画嘴 + 纯音频口型 + 网格变形）。不再走 Live2D/See-through 拆层、自动拆层+网格嘴、按颜色逐像素抠眼、眼眶内局部变形、多张嘴型图切换、按文字对齐口型这些路线。

调研时间：2026-11-27。git 工作区有大量未提交改动和未跟踪文件，本文以工作区实际内容为准。

---

## 0. 结论速览

1. **桌面工作台目前没有"上传一张图"的入口。** `src/views/CreateView.vue` 只走"写设定 → 生图模型出图 → 自动拆层绑定 → 生成嘴型贴图 → 试听"。`buildCharacterFromImage()`（`src/services/agent/createCharacter.ts`）支持从图建角色，但只有局部重绘 `redrawPart()` 在调用它，界面上没有用户可选图的地方。
2. **现有运行时是另一条路线。** `src/services/render/StageRuntime.ts`（1593 行，基于 pixi.js）渲染的是"自动拆出的多图层 + 嘴部网格形变 + 预渲染嘴型贴图交叉淡入"，和西瓜播放器的"一张图 + 眼睛三层 + 程序化嘴"不是一回事，无法增量改造，应新写一个运行时并行接入，稳定后整体下线旧的。
3. **可以直接复用的：** TTS 合成与语音队列（`ttsQueue.ts`、`providers/tts.ts`、`providers/fishLive.ts`）、流式 PCM 播放的调度部分（`pcmStreamPlayer.ts`）、音频解锁（`player.ts` 的 `installAudioUnlock`）、服务商/Key/设置（`useProviderStore`、`keyVault`、设置页）、图像编辑接口 `editImage()`、MediaPipe 加载（`cv/landmarker.ts`、`cv/segmenter.ts`）、RMBG 抠图（`cv/matting/*`）、SQLite 角色存储（`src-tauri/src/db.rs` + `storage/characterRepo.ts`）、聊天与人设（`services/chat/*`）、`speechDrive.ts` 的 `levelTrack` 算法（与 `openTrack()` 同一算法）。
4. **用户点名的 `Live2DCreateView`、`AvatarLabView`、RuiC / mesh-avatar 在工作区和 git 历史里都不存在**（`rg -i "live2d|ruic|mesh-avatar|avatar-lab"` 在 src/ 无结果；`git log --all --name-only` 也无匹配），已经删干净。但"自动拆层 + 网格嘴 + 嘴型贴图"这一整套仍在主流程里，是要下线的主体。
5. 第一阶段可以在约 3～5 个工作日内在桌面应用里跑通"选图 → 标点/确认 → 生成闭眼图 → 播放一段音频说话"，不动旧流程。

---

## A. 西瓜播放器（`public/watermelon.html`）逐环节拆解

### A.1 环节、输入、输出

| 环节 | 函数 / 位置 | 输入 | 输出 | 每次耗时 |
|---|---|---|---|---|
| 加载素材 | `ready`（第 45 行） | `/watermelon/rest.png`、`rest-closed.png`，均 1024×1024 | 两个 `Image` | 一次 |
| 嘴底板 | `wipedPlate(img)` | 原图、`MOUTH` 两个嘴角 | 抹掉闭嘴笑线的 1024 画布（按列用最底行皮肤色、按亮度差混合） | 一次，<5ms |
| 预生成画布 | `buildMouths()` | 睁眼/闭眼两张图 | `pics.rest / rest-closed / wiped / wiped-closed` 四张画布 | 一次 |
| 眼睛分层 | `buildEyes()` | `pics.rest`、`EYE_SHAPES`（眼眶多边形 + 瞳孔椭圆）、`EYE_REACH` | 每只眼 `{x0,y0,w,h, open 覆盖率, white 眼白底层, irisPx 预乘瞳孔层}` | 一次，每只眼约 10～40ms |
| 头发权重 | `buildHair()` | `pics.rest`、网格顶点、`CX`、蓝色阈值 | `hair[nVert]` 每个顶点 0～1 的头发摆动权重（两遍 3×3 平滑） | 一次，<20ms |
| 口型轨道 | `openTrack(samples, rate)` | 整段解码后的 PCM | 100 帧/秒的张嘴程度 0～1，整体提前 3 帧（30ms） | 一次，10 秒音频约 20ms |
| 每帧取口型 | `trackAt(track, t)` | 轨道、`audio.currentTime` | 当前张嘴程度 | 每帧 |
| 每帧画脸 | `upload(closed, open)` | 是否闭眼、张嘴程度、视线 | 把底板 + `drawMouth` + `warpBrows` + `placeEyes` 合到 1024 画布，再 `texImage2D` 上传 | 每帧约 2～5ms（CPU 合成 + 4MB 纹理上传） |
| 画嘴 | `drawMouth(g, open)` | 嘴角、`MOUTH_RANGE`、`MOUTH_COLORS` | 在画布上画口腔渐变、舌、上牙、描边 | 每帧 |
| 眉毛 | `warpBrows(gy)` | `BROWS` 两个椭圆、视线幅度 | 椭圆内纵向位移 | 每帧 |
| 眼睛 | `placeEyes(dx, dy)` | `EYES`、视线位移 | 眼眶内像素 = 眼白层 ⊕ 平移瞳孔层，按覆盖率与原图混合 | 每帧 <1ms |
| 呼吸 | `breathOf(dt)` | 时间 | 0～1，周期 3.2～4.6 秒随机 | 每帧 |
| 说话动作 | `talkOf(level, dt, t)` | 张嘴程度 | 头部 `angleX/Y/Z`：音节峰值触发点头（弹簧）、说话时随机朝向和漂移 | 每帧 |
| 网格变形 | `bodyAt()`、`deform(pose)` | 40×46 网格、pose（头部三轴、呼吸、身体偏航/滚转、头发摆、视线） | 顶点位置 `pos` | 每帧 <1ms |
| 绘制 | `draw(pose)` | `pos`、纹理 | WebGL 三角形网格，白色清屏 | 每帧 |
| 主循环 | `frame(now)` | 鼠标、音频、随机 | 视线缓动、定时眨眼（0.13 秒，间隔 2.8～3.7 秒）、头部弹簧、头发弹簧 | 每帧 |

### A.2 写死给西瓜角色的常量

| 常量 | 位置 | 含义 | 通用化方式 |
|---|---|---|---|
| 1024 | 全文（`plate.width = 1024`、顶点着色器 `aPos / 1024.0`、网格 `x/1024`、`buildHair` 的 `1023`） | 图片边长 | 改为图片实际 `width/height`；着色器传 `uImage` 尺寸 |
| `CX = 568` | 第 23 行 | 头部/身体的水平中心 | 两眼中点与嘴中点的平均 x |
| `CY = 410` | 第 23 行 | **未被使用** | 删除 |
| `RX = 230, RY = 210` | 第 23 行；`deform()` 的 `shiftX/shiftY` | 脸的半宽/半高，决定转头时整脸平移量 | 以"脸尺度" `s` 表示：`RX ≈ 1.6 × 两眼瞳孔中心距离`；真人可直接用脸轮廓 |
| `NECK = 548` | 第 23 行；`deform()` 的头部旋转中心 | 头身分界（下巴下方） | 真人：下巴关键点 152 的 y 加 0.1s；二次元：嘴中点 y + 0.21s（西瓜：499+49），可拖动 |
| `COLS = 40, ROWS = 46` | 第 24 行 | 网格密度 | 按图片宽高比算，保持约 25px 一格 |
| `MOUTH.left/right` | 第 29 行 | 两个嘴角 | 检测或用户点选 |
| `MOUTH_RANGE` | 第 32 行 | 张嘴半宽 8～18、深 4～27、上唇抬 1～3（像素） | 按嘴角距离 `D`（西瓜 37.2px）缩放：半宽 0.22D～0.48D、深 0.11D～0.73D、上唇 0.03D～0.08D |
| `MOUTH_SHUT = 0.06` | 第 34 行 | 低于此值显示原图闭嘴 | 可保留为全局默认 |
| `MOUTH_COLORS` | 第 35 行 | 嘴线、口腔深/浅、舌、牙 | 从原图取色（见 C.5） |
| `wipedPlate` 的 `-6 / -8 / 22 / 12` | 第 59～60 行 | 抹笑线的矩形 | 按 `D` 缩放：左右各 0.16D，上 0.22D，高 0.6D |
| `EYE_SHAPES` | 第 231 行 | 两只眼的眼眶多边形与瞳孔椭圆 | 检测或用户标点（见 C.2） |
| `EYE_REACH = {x:8, y:6}` | 第 250 行 | 视线最大位移 | 按眼眶宽 `W_eye` 缩放：x ≈ 0.11W_eye，y ≈ 0.08W_eye（西瓜眼眶宽约 72px），并受"瞳孔不能全部出眶"约束 |
| `buildEyes` 的 1.02 / 1.1 / 1.12 / 1.2 / 1.32、`top+3` | 第 289～341 行 | 瞳孔软边与眼白替换范围 | 与画风无关，保留为默认值；`+3` 建议按瞳孔 ry 的 8% 取，至少 2px |
| `BROWS` | 第 380 行 | 眉毛椭圆 | 真人用眉毛关键点；二次元默认放在眼眶上沿上方 0.35×眼宽，可拖动 |
| `warpBrows` 系数 2.4 | 第 420 行 | 眉毛跟随视线的位移 | 按 `s/230` 缩放 |
| `buildHair` 的蓝色阈值 `b > 95 && b > r+35 && b > g && r < 140` | 第 441 行 | 识别西瓜的蓝色头发 | 改为头发遮罩（见 C.4） |
| `buildHair` 的 `y < 860`、`side < 175 && y > 630`、椭圆 `(CX, 400)` 半径 `250×260`、阈值 0.45、`smooth(500, 760)` | 第 442～446 行 | 头发区域与"越往下摆得越多" | 改写成以 `NECK`、`s`、身体底部 `B` 表示的相对值（见 C.4 表） |
| `bodyAt` 的 `830/990`（腰下不动）、`530/600/660/760`（肩部呼吸带）、`0.015`、`4`、`300`、`py = 1000` | 第 571～588 行 | 身体呼吸与偏航、滚转支点 | 同上，相对 `NECK`、`s`、`B` |
| `deform` 的 `545/680`（头部权重过渡）、`waist = 850`、`340` | 第 607～627 行 | 头部刚性区域、前倾的腰部支点 | 同上 |
| 头发风 `11、4`，头发摆幅上限 `±18` | 第 601、750 行 | 像素单位 | 按 `s/230` 缩放 |
| 视线映射 `0.38`、`2.6` | 第 663 行 | 眼睛所在的屏幕高度比例 | 用眼睛 y / 图片高度 |
| 音频 `/demo-pack/speech.mp3`、`TRACK_LEAD = 3` | 第 689、485 行 | 演示音频、口型提前 30ms | 由 TTS 提供音频；提前量保留 |
| 白色背景 `clearColor(1,1,1,1)` | 第 654 行 | 画布背景 | 角色抠图后叠在可选背景上 |

### A.3 结论

- 只有"标形状"（两个眼眶多边形、两个瞳孔椭圆、两个嘴角、两条眉毛）和"头身分界、头发区域"是角色相关的。其余算法都是通用的，只需把像素常量换成相对量。
- 每帧在 CPU 上重新合成整张 1024 图并上传纹理，是目前唯一的性能隐患（桌面没问题，大图或多开时会吃力）。后续可把眼睛和嘴的合成移进片元着色器，第一阶段不必动。
- 整张图（含背景）参与网格变形。白底时看不出来，换成有背景的照片，头动时背景会被拉扯，所以通用流程需要抠图（见 C.1）。

---

## B. 桌面工作台现状

### B.1 路由与页面（`src/router/index.ts`）

| 路由 | 页面 | 现状 |
|---|---|---|
| `/` | `HomeView.vue`（872 行） | 角色列表、导入 ZIP |
| `/create` | `CreateView.vue`（2538 行） | 四步向导：服务商 → 角色设定（文字）→ 生成与绑定 → 人设与声音。**只能文生图，没有选图** |
| `/demo/record` | `DemoRecordView.vue`（216 行，未跟踪） | 加载 `public/demo-pack`，跑固定编排录屏用 |
| `/character/:id` | `CharacterView.vue`（1797 行） | 舞台 + 聊天 + TTS 说话 + 嘴型贴图生成/重画 + 导出 ZIP/PSD |
| `/character/:id/edit` | `CharacterEditView.vue`（606 行） | 编辑人设、声音、口型模式（`visemeMode`） |
| `/settings/providers*` | `SettingsProvidersView`、`SettingsProviderCreateView`、`SettingsProviderView` | 服务商与 Key |
| `/settings/general` | `SettingsGeneralView.vue` | 导入导出、本地抠图模型 |

不存在 `Live2DCreateView`、`AvatarLabView`。

### B.2 角色数据模型（`src/types/character.ts`）

- `CharacterManifest`：`format: 'lingshu-avatar'`、`formatVersion: 1`，以多图层为中心：`layerOrder`、`layers: Partial<Record<LayerId, LayerDef>>`（`hairBack/body/head/face/eyeL/eyeR/mouth/mouthCavity/blush/hairFront...`）、`textures`、`expressions`、`mouthStates?: MouthStateSet`（预渲染嘴型）、`capabilities.blink/mouth: 'texture'|'warp'|'none'`、`tier: 'full'|'layered-lite'|'portrait-plus'|'portrait'`。
- `CharacterRecord`：`manifest + rig: RigDocument + persona + layers: Record<string, Blob> + thumbnail`。
- 新做法需要的"眼眶多边形、瞳孔椭圆、嘴角、网格参数、头发权重、闭眼图"在现有模型里都没有位置，需要新格式（见 C.6）。

### B.3 现在从"生成"到"说话"的实际流程

1. `CreateView.startGenerate()` → `createCharacter()`：`buildBasePrompt(spec)` → `generateImage()` 文生图。
2. `buildCharacterFromImage()`：缩到长边 1536 → 并行 `detectFaceLandmarks()`（MediaPipe 478 点）、`segmentImage()`（MediaPipe 多类分割）、可选 `analyzeCharacterImage()`（多模态模型审图）→ `buildMattingForeground()`（RMBG-1.4，onnxruntime-web）→ `computeFaceGeometry()` + `checkFaceGeometry()` → `buildLayeredCharacter()`（`imaging/layers.ts`，切出头发前后、头、身体、眼、嘴、口腔等图层）→ 失败降级为单图 `buildPortraitFallback()` → `buildRig()`（`rig/buildRig.ts`，网格与参数绑定、`mouthFieldFor()` 嘴部形变场）。
3. 可选 `refineParts()`（分部精修，蒙版编辑后**整图重新拆层**）。
4. `upgradeMouthCavity()`（`agent/openMouthReference.ts`，编辑一次嘴得到真实口腔像素）。
5. `generateMouthStates()`（`agent/generateMouthStates.ts`，4 次图像编辑生成 `open/round/teeth/purse` 嘴型贴图，`findOffset()` 对齐后贴回）——这是工作区未提交的新增（`git diff src/views/CreateView.vue` 第 410～440 行）。
6. 试听 / 角色页说话：`SpeechQueue.speak()`：
   - 非流式：`synthesizeSpeech()` 按句合成 → `SpeechPlayer.play()` 解码，同时算三套口型：`computeEnvelope()`、`analyzeMouthShapes()`（`viseme.ts`）和 `speechTracks()`（`speechDrive.ts` 的 `levelTrack + vowelTrack`）。
   - 流式（Fish Audio）：`speakFishLive()` → `PcmStreamPlayer.append()`，每来一块就**对全部已收样本重算** `speechTracks()`（`pcmStreamPlayer.ts` 第 118～125 行，时间复杂度随句长平方增长，且 90 分位归一化会回溯改变已播部分）。
   - 渲染循环（`CharacterView.startMouthLoop()` 第 167～181 行、`CreateView.pumpMouth()`）：有嘴型贴图就 `setMouthState(MouthDrive 选出的贴图)`，否则 `setMouthShape(viseme 形状)` 驱动网格嘴形变。
7. 保存：`useCharacterStore` → `characterRepo.save()` → Tauri `db_characters_save`，表 `characters`（manifest/rig/persona 为 JSON 文本）+ `character_layers`（每图层一行 BLOB）。浏览器版走 IndexedDB。

### B.4 模块去留

**保留复用（不改或小改）**

| 模块 | 用途 | 需要的改动 |
|---|---|---|
| `services/audio/ttsQueue.ts` `SpeechQueue` | 按句合成 / 流式会话、停止、错误 | 新增 `openness(): number`，去掉 `mouthState()/mouthShape()` |
| `services/audio/pcmStreamPlayer.ts` | 流式 PCM 在音频时钟上无缝排队 | 换掉口型部分为增量版 `StreamingOpenTrack`；预缓冲调到约 100ms |
| `services/audio/player.ts` | `getAudioContext`、`installAudioUnlock`、`SpeechPlayer` 播放 | 口型改为只算 `openTrack` |
| `services/audio/speechDrive.ts` | `levelTrack`（= `openTrack`）、`sampleTrack` | 导出 `levelTrack`，`vowelTrack`/`MouthDrive` 随嘴型贴图一起下线 |
| `services/providers/*`（`image.ts`、`tts.ts`、`fishLive.ts`、`http.ts`、`catalog.ts` 等） | 供应商调用 | 不改 |
| `stores/useProviderStore.ts`、`storage/keyVault.ts`、`storage/providerSettings.ts`、设置页 | 服务商、Key、角色用途绑定 | 不改 |
| `services/cv/landmarker.ts`、`cv/segmenter.ts`、`cv/matting/*`、`cv/masks.ts` | MediaPipe、多类分割（含 hair 类）、RMBG 抠图、遮罩工具 | 补充虹膜索引常量 |
| `services/imaging/canvas.ts`、`imaging/blob.ts` | 读写图片、缩略图 | 不改 |
| `imaging/compose.ts` 中的 `maskToProviderPng`、`scaleCanvas`、`flattenOnColor`、`canvasToPngBlob`、`scaleBlobToCanvas` | 发给编辑接口前的预处理 | 移到 `imaging/providerPrep.ts`，其余依赖图层的函数随旧流程删除 |
| `generateMouthStates.ts` 中的 `findOffset()` | 编辑结果与原图对齐 | 抽到 `imaging/align.ts`，闭眼图贴回要用 |
| `storage/characterRepo.ts`、`recordTransfer.ts`、`src-tauri/src/db.rs` | 角色存储 | 表结构不改，manifest 里存新格式（见 C.6） |
| `services/chat/*`、`agent/persona.ts`、`types/persona.ts` | 聊天、人设 | `voice.visemeMode` 字段弃用 |
| `pack/exportZip.ts`、`pack/importZip.ts` | 角色包导入导出 | 支持 v2 |

**被新做法替代、应下线的（依据：属于用户已否决的路线或只为其服务）**

| 模块 | 依据 | 处理 |
|---|---|---|
| `render/StageRuntime.ts`、`render/faceVariants.ts`、`render/layerVisibility.ts`、`components/stage/AvatarStage.vue` | pixi 多图层运行时；`createMouthPatchLayer()` 交叉淡入嘴型贴图，`createMouthVariantTextures()` 画多种嘴图，`HEAD_PARALLAX_FRAGMENT`/`EYE_GAZE_FRAGMENT` 是"局部变形代替分层"的做法（眼睛只在固定椭圆里推像素，第 55～68 行） | 新运行时稳定后删除；`faceVariants.createClosedEyeTexture()` 的取色思路（`sampleSkin`、`sampleLashColor`）可借鉴给闭眼回退 |
| `render/mouthDeform.ts`、`imaging/mouthCavity.ts`、`agent/openMouthReference.ts` | 网格嘴形变 + 画/编辑口腔，被 `drawMouth()` 程序化画嘴替代 | 删除 |
| `agent/generateMouthStates.ts`、`audio/mouthStates.ts`、`types/character.ts` 的 `MouthStateId/MouthStateSet/mouthStates`、`speechDrive.ts` 的 `MouthDrive/vowelTrack` | 多张嘴型图切换，用户已否决 | 删除（保留 `findOffset` 见上） |
| `imaging/layers.ts`、`rig/buildRig.ts`、`types/rig.ts`、`cv/upsample.ts`、`cv/geometry.ts` 中只服务拆层的部分 | 自动拆层 + 绑定 | 删除；`geometry.ts` 里 `checkFaceGeometry()` 的"人脸是否可信"检查可保留 |
| `agent/redrawPart.ts`、`agent/redrawPlan.ts`、`agent/reviewCharacter.ts`、`agent/vision.ts` | 部位重绘后整图重新拆层；多模态审图服务于拆层质量 | 随旧创建流程下线；审图如需保留可后议 |
| `audio/speechMouth.ts` + 依赖 `pinyin-pro` | 按拼音对齐口型，用户已否决；只被 `tests/unit/speech-mouth.test.ts` 引用 | 第一阶段即可删除 |
| `audio/viseme.ts`、`audio/envelope.ts`、`persona.voice.visemeMode`、`CharacterEditView` 的口型模式下拉框 | 第三套、第四套口型分析，统一为 `openTrack` | 下线 |
| `pack/exportPsd.ts` + 依赖 `ag-psd` | 导出 PSD 给 Cubism Editor 手工绑定（Live2D 路线；工作区 diff 已把 `CreateView` 里"可在 Cubism Editor 里继续手工绑定"的文案删掉） | 删除 |
| `views/DemoRecordView.vue`、`/demo/record` 路由、`public/demo-pack/`（16MB，除 `speech.mp3`）、`scripts/record-demo.mjs`、`scripts/gen-mouth-xiaoli.mjs`、`scripts/gen-turn-and-speech.mjs` | 旧多图层包 + 嘴型贴图的演示与素材脚本 | 删除；`speech.mp3` 移到 `public/samples/` 供测试（`watermelon.html` 第 689 行在用） |
| `scripts/autorig/*`、`scripts/agnes_video.py`、`scripts/green_screen.py` | 全身拆件拼装、图生视频实验，与本路线无关 | 移出仓库或删除 |
| `experiments/vrm-demo/`（154MB，含 node_modules，未跟踪） | 3D VRM 路线验证 | 移出仓库 |
| `docs/previews/_check*`、`_frames`、`_mouth`、`_shake` | 调试截图 | 删除，保留两个 demo mp4 |
| `pixi.js` 依赖 | 只被 `StageRuntime.ts`、`faceVariants.ts` 使用 | 随旧运行时删除 |

**保留的离线脚本**：`scripts/prepare-assets.mjs`、`verify-models.mjs`（下载 MediaPipe 模型与 wasm）、`masked_edit.py`、`sensenova_image.py`（手工验证编辑接口时有用，可放 `scripts/tools/`）。

**单元测试**（`tests/unit/`）：`speech-drive`、`pcmStreamPlayer`、`chat`、`pack`、`tauriBridge`、`matting` 保留；`mouth-deform`、`mouth-states`、`speech-mouth`、`viseme`、`envelope`、`layers-algo`、`layer-visibility`、`redraw`、`review`、`face-geometry`（部分）随对应模块删除。

---

## C. 新角色创建流水线

整体流程：

```
选图 → 规范化/抠图 → 五官定位（自动） → 在原图上确认、拖点修正（实时预览视线与张嘴）
     → 闭眼图（图像编辑，只改眼睛；失败回退程序化）→ 身体网格与头发权重（自动 + 可刷）
     → 取色 → 写入角色包 → 试听（TTS 或本地音频）→ 保存
```

### C.1 导入与规范化

- 入口：新创建页第一步"选一张图"，支持拖拽、文件选择；保留"用文字生成一张"作为可选的第二入口（复用 `generateImage()`），生成后进入同一流水线。
- 方向与色彩：用 `createImageBitmap(blob, { imageOrientation: 'from-image' })` 处理 EXIF 旋转；统一转 sRGB 8 位。
- 尺寸：长边缩到 1024（可在设置里改 1536）。坐标全部以规范化后的图片像素为准。不强制正方形，网格按宽高比生成。
- 构图检查（基于检测到的脸）：脸宽应在图宽的 18%～45%，脸中心在上半部；过小时建议裁剪，并给出"自动裁到半身"按钮：以脸为中心，脸宽占 30%，眼睛位于高度 35% 处，向下尽量保留到胸口。
- 背景：
  - 默认：抠图（复用 `buildMattingForeground()`，RMBG-1.4；不可用时退到 `segmentImage()` 或 `foregroundFromColorKey()`），角色存为带透明通道的 PNG，运行时画在用户选的纯色/渐变/图片背景上。这样头动时不会拉扯背景，也不需要补背景。
  - 可选"保留原背景"：背景层静止，前景层变形；被前景让出的缝隙用背景模糊延展填补（只在头部轮廓外 1～2% 宽度内，转头幅度小时看不出）。放到后续阶段。
  - 白底/纯色底立绘：边缘连通的近白像素直接设为背景（`scripts/green_screen.py` 同思路），比跑模型快。

### C.2 五官定位

统一输出（图片像素坐标）：

```ts
interface FaceShapes {
  eyes: [EyeShape, EyeShape]          // 按画面左、右
  brows: [BrowShape, BrowShape]
  mouth: { left: Point; right: Point } // 两个嘴角
  source: 'mediapipe' | 'anime-auto' | 'manual'
  confidence: number                  // 0~1，低于阈值强制用户确认
}
interface EyeShape { opening: Point[]; iris: { cx: number; cy: number; rx: number; ry: number } }
interface BrowShape { cx: number; cy: number; rx: number; ry: number }
```

#### 真人照片：MediaPipe Face Landmarker

`cv/landmarker.ts` 已加载 `face_landmarker.task`（478 点，含虹膜）。映射：

| 目标 | 画面左眼（被摄者右眼） | 画面右眼（被摄者左眼） |
|---|---|---|
| 眼眶多边形 | `LEFT_EYE_RING_INDICES` = 33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246 | `RIGHT_EYE_RING_INDICES` = 362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398 |
| 虹膜中心 | 468 | 473 |
| 虹膜边缘 | 469, 470, 471, 472 | 474, 475, 476, 477 |
| 眉毛 | 70, 63, 105, 66, 107（`LEFT_BROW_INDICES`） | 336, 296, 334, 293, 300 |
| 嘴角 | 61 | 291 |

（仓库现有常量按"画面左右"命名；MediaPipe 官方的 LEFT/RIGHT 是被摄者视角，两者相反。实现时用调试叠图核对一次。）

换算：

- 眼眶：16 点按顺序做 Catmull-Rom 插值到约 32 点，再整体向内收 0.6px（"宁紧勿松"）。MediaPipe 的眼眶点落在睑缘上，真人睫毛细，一般无需再调。
- 虹膜：`cx, cy` 取中心点；`rx` 取 4 个边缘点到中心水平距离的最大值，`ry = rx`（真人虹膜接近圆，被眼睑挡住的部分由 `buildEyes()` 按列补全）。若 `rx` 大于眼眶高度的 0.9 倍属正常；若小于眼眶宽的 0.15 倍视为检测失败。
- 眉毛：5 点取包围盒，`cx, cy` 为中心，`rx` 为半宽，`ry` = 半宽 × 0.32。
- 置信度：`checkFaceGeometry()` 无问题、两眼高度差 < 眼宽 30%、嘴角在两眼下方 → 0.9；否则降为 0.4 并进入用户确认。

#### 二次元：自动尝试 + 用户点选/拖点

1. **先试 MediaPipe**，结果过 `checkFaceGeometry()` 且眼眶与虹膜落在"深色瞳孔块"上（虹膜椭圆内平均亮度比眼眶内其余部分低 25% 以上）才采用，但仍标为需确认。二次元眼睛大，MediaPipe 的眼眶通常偏小，需要用下面第 3 步的吸附修正。
2. **否则请用户点击**：每只眼 4 下（外眼角、内眼角、上睑最高点、下沿最低点），再点 2 下嘴角。共 10 下，界面给示意图和顺序提示。也可简化为每只眼点 1 下瞳孔中心，由第 3 步自动扩展，点错再补点。
3. **自动拟合（每只眼本地 10～30ms）**：
   - 初始眼眶：上沿用"外眼角 → 上睑点 → 内眼角"的二次曲线，下沿用"外眼角 → 下沿点 → 内眼角"，各采 12～14 点。
   - 估计眼白色：初始眼眶内亮度最高的 20% 像素且低饱和的中位色。
   - 瞳孔椭圆：在初始眼眶内，计算每像素到眼白色的颜色距离，Otsu 阈值二值化 → 取面积最大连通块 → 填洞（高光） → 取连通块边界点中**不贴眼眶上沿**的部分（上沿被睫毛挡住）做最小二乘椭圆拟合（Fitzgibbon 直接法，或用二阶矩近似）。约束 `ry` 在 `rx` 的 1.0～1.4 倍之间；顶部不可见时按 `ry = 1.2 rx` 由底部位置反推 `cy`（同 `docs/eye-layering.md` 的手工规则）。
   - 眼眶吸附：沿初始多边形每个点的法线方向 ±6px 搜索。上沿找"暗（睫毛）→ 亮（眼白或瞳孔浅描边）"的最大梯度位置；下沿找"眼白 → 肤色"的色相变化位置。吸附后做一次 3 点平滑，再整体内收 0.5px。
   - 嘴角：若用户没点，在两眼中点下方 0.55～0.85 倍眼距的范围内找"最暗的细横线"（逐行求水平方向暗像素的连续长度，取最长段的两端）作为建议值。
   - 眉毛：在眼眶上沿上方 0.2～0.6 倍眼宽范围内找暗色带；找不到就用默认位置，交给用户拖。
4. **确认界面**（新组件 `LandmarkEditor.vue`）：
   - 原图上叠绿色眼眶多边形、紫色瞳孔椭圆、橙色嘴角、蓝色眉毛椭圆。
   - 每只眼有一个放大 6 倍的小窗，可拖多边形顶点（双击加点、右键删点）、拖椭圆中心和四个控制柄。
   - **实时预览**：右侧小舞台直接跑新运行时，鼠标在预览上移动就能看瞳孔移动；"张嘴"滑块看 `drawMouth()` 的效果。这样用户确认的是效果而不是线条。
   - 一键"把视线推到四个角"截图检查（对应 `docs/eye-layering.md` 的常见问题表）。

### C.3 闭眼图生成

输入：规范化原图、两只眼的 `EyeShape`、当前图像供应商（`useProviderStore.roleProvider('image')`）。

1. **裁剪**：取两只眼眶 + 眉毛的包围盒，向外扩到宽为两眼外眼角距离的 1.6 倍、高为宽的 0.75 倍，以免模型看不到脸的上下文；按 `editSizeForProvider()` 缩放。
2. **蒙版**：两只眼眶多边形向外膨胀"眼眶高度的 35%"（盖住睫毛和眼睑），羽化 2px。
3. **调用 `editImage()`**：
   - `openai-compatible`：带 mask 的严格局部编辑（`providerSupportsMaskEdit()` 为真）。
   - `sensenova`、`ark` 等只支持参考图编辑：发送裁剪图，`promptExtend: false`（`image.ts` 注释提到 SenseNova 改写提示词会乱改）。
   - 提示词（中英双写，参考 `generateMouthStates.ts` 的写法风格）：只闭上双眼，上睫毛落下成一条自然弧线，保持画风、线条粗细、肤色、眉毛、头发、脸型完全不变，不要改变嘴和其它任何地方。
4. **贴回**：`findOffset()`（从 `generateMouthStates.ts` 抽出）在眼睛附近 ±12px 内找最佳平移 → 只把蒙版范围内的像素合成到原图 → 得到与原图同尺寸的 `restClosed`。蒙版外永远是原图像素，所以参考图编辑把别处画歪也不影响。
5. **自动校验**：
   - 瞳孔已消失：原瞳孔椭圆内，与原瞳孔平均色距离小于阈值的像素比例 < 15%。
   - 不是没改：蒙版内平均差异 > 某阈值。
   - 没有越界：蒙版边缘一圈的差异小于阈值（接缝检查）。
   - 不通过自动重试 1 次（换一个更直白的提示词），再不通过进入回退。
6. **回退（本地，毫秒级）**：
   - 程序化闭眼：眼眶内用其下方皮肤色按列填平（与 `wipedPlate()` 同法），再沿"眼眶上沿下移到眼眶高度 55% 处"画一条弧形睫毛线，线色取原上睫毛最暗 10% 像素中位色（参考 `faceVariants.ts` 的 `sampleLashColor()`），线宽为眼眶高度的 8%，两端渐细，眼尾加短翘。
   - 用户上传自己的闭眼图（与原图同尺寸，或自动对齐后裁入）。
   - 用户在预览里可以对比"生成 / 程序化"两种结果并选择，也可以单独重新生成。
7. 结果展示：原图与闭眼图并排，下方实时预览眨眼。

### C.4 身体网格参数与头发权重

从检测结果推导锚点，再把西瓜的常量全部改写为相对量：

- 脸尺度 `s`：真人取脸轮廓半宽；二次元取 1.6 × 两瞳孔中心距离（西瓜：1.6 × 143 ≈ 230 = `RX`）。
- `CX`：两眼中点与嘴中点的平均 x。
- `NECK`：真人取下巴点 152 的 y + 0.1s；二次元取嘴中点 y + 0.21s。界面上显示一条可拖的水平线"头身分界"。
- 身体底部 `B`：前景遮罩最底部的 y（半身像通常就是图片底边）。
- 腰线 `W` = `NECK + 0.63 (B − NECK)`。

| 西瓜原值 | 含义 | 相对表示（西瓜代入后应还原） |
|---|---|---|
| `smooth(545, 680)` | 头部刚性权重过渡 | `NECK − 0.01s` → `NECK + 0.57s` |
| `smooth(530, 600) × (1 − smooth(660, 760))` | 肩部呼吸带 | `NECK − 0.08s`～`NECK + 0.23s` 升，`NECK + 0.49s`～`NECK + 0.92s` 降 |
| `1 − smooth(830, 990)` | 腰以下不动 | `NECK + 0.59 (B−NECK)` → `NECK + 0.93 (B−NECK)` |
| `waist = 850` | 前倾支点 | `W` |
| `py = 1000` | 身体滚转支点 | `B − 0.05 (B−NECK)` |
| 呼吸 4px、偏航 300×0.08 | 位移幅度 | 乘 `s / 230` |
| 头发椭圆中心 `(CX, 400)`、半径 `250×260`、阈值 0.45 | 头顶附近不摆，越外越摆 | 中心 `(CX, NECK − 0.64s)`，半径 `1.09s × 1.13s` |
| `smooth(500, 760)` | 越往下摆幅越大 | `NECK − 0.21s` → `NECK + 0.92s` |
| `y < 860`、`side < 175 && y > 630` | 排除腰以下和胸前 | `y < NECK + 0.68 (B−NECK)`；排除 `|x−CX| < 0.76s 且 y > NECK + 0.36s` |

**头发遮罩**（替代蓝色阈值），按顺序尝试：

1. 真人：`segmentImage()` 的多类分割（`selfie_multiclass_256x256`，类别含 hair），上采样到原图尺寸。
2. 二次元或分割失败：在前景内、头部包围盒（`CX ± 1.4s`，`NECK − 1.6s` 到 `B`）里做 k-means（k = 5，Lab 色彩空间，降采样到 256 边长，<30ms）。头发簇 = 头顶一条带状区域（眼睛上方 0.5s～0.9s、`CX ± 0.5s`）里占比最高的簇；排除与脸部肤色簇、眼白簇相同的簇。取与头顶带连通的部分。
3. 都不可靠时，把"前景 − 脸椭圆 − 肩线以下中间部分"当作头发的粗略估计，并提示用户刷一下。
4. 用户修正：在确认界面上提供"头发刷"，直接在网格顶点上刷权重（41×47 个点，刷子半径 2～3 格），所见即所得：刷完立刻能在预览里看头发摆动。网格权重就是运行时实际用的数据，比刷像素遮罩便宜得多。

权重公式沿用 `buildHair()`：`w = min(1, max(0, 椭圆距离 − 0.45) × 1.5) × hang(y)`，仅对头发遮罩内的顶点；最后两遍 3×3 平滑。

### C.5 自动取色

全部本地，几毫秒：

- **皮肤色**：两嘴角连线下方 0.3D～0.6D、宽 1D 的小区域，以及两眼下方脸颊区域的亮度中位色（排除过暗、过饱和的像素）。用于 `wipedPlate()`（它本来就按列取下方皮肤，色值主要给程序化闭眼和腮红用）。
- **嘴线色 `line`**：两嘴角之间连线上，每列取最暗像素，再取中位数。
- **口腔 `deep` / `inner`**：以 `line` 为基础，在 HSL 中把色相拉向 350°，`deep` = 亮度 0.22、饱和度 0.5；`inner` = 亮度 0.40、饱和度 0.45。再与皮肤色的色相做 15% 混合，使冷暖与画风一致。
- **舌 `tongue`**：皮肤色与 `rgb(232,126,136)` 按 6:4 混合。
- **牙 `teeth`**：取 `buildEyes()` 算出的眼白行中位色中最亮的一行，再向暖白 `rgb(255,252,250)` 混合 50%（让牙与眼白同一画风的"白"）。
- 西瓜的 `MOUTH_COLORS` 作为单元测试的期望区间（允许每通道 ±25）。
- 结果写入角色包，确认界面提供 5 个色块可手动改。

### C.6 角色包格式（v2）

文件布局（ZIP 导出与数据库存储一一对应）：

```
manifest.json      角色包描述（下面的 schema）
persona.json       人设（沿用 types/persona.ts）
images/rest.png          睁眼闭嘴原图（规范化后，含透明通道）
images/rest-closed.png   闭眼图
images/source.png        用户原始上传（可选，便于重做）
images/background.png    背景（可选）
thumbnail.png
```

`manifest.json` 草案（TypeScript 类型，用 zod 校验，放在目前为空的 `src/schemas/` 下）：

```ts
interface AvatarPackV2 {
  format: 'lingshu-avatar'
  formatVersion: 2
  kind: 'face25d'
  id: string
  name: string
  createdAt: number
  updatedAt: number
  image: { width: number; height: number }       // 规范化后尺寸
  files: {
    rest: string                                 // 'images/rest.png'
    restClosed: string
    source?: string
    background?: string
    thumbnail?: string
    persona: 'persona.json'
  }
  face: {
    eyes: [EyeShape, EyeShape]
    brows: [BrowShape, BrowShape]
    eyeReach: { x: number; y: number }           // 像素
    source: 'mediapipe' | 'anime-auto' | 'manual'
  }
  mouth: {
    left: Point
    right: Point
    range: { w: [number, number]; h: [number, number]; lift: [number, number] }  // 像素
    shut: number                                 // 默认 0.06
    colors: { line: string; deep: string; inner: string; tongue: string; teeth: string }
    wipeBox?: Rect                               // 不填则按嘴角距离推算
  }
  body: {
    centerX: number                              // CX
    neckY: number                                // NECK
    bottomY: number                              // B
    faceScale: number                            // s
    grid: { cols: number; rows: number }
    hairWeights: number[]                        // (cols+1)*(rows+1) 个 0~1，保留 2 位小数
  }
  colors: { skin: string; blush: string }
  expressions: ExpressionParams                  // 见 C.8
  motion?: Partial<MotionTuning>                 // 呼吸、点头、头发幅度的个性化倍率，缺省用全局默认
  provenance: {
    closedEyes: 'generated' | 'procedural' | 'uploaded'
    imageProviderId?: string
    imageModel?: string
    pipelineVersion: string                      // 例如 'face25d-1'，算法变化时用于提示"可重新生成"
  }
  notes?: string[]
}
```

存储：

- Tauri / SQLite：不改表结构。`characters.manifest` 存上面的 JSON，`characters.tier` 填 `'face25d'`，`characters.rig` 填 `'{}'`（或存 `body` 段，二选一，建议直接放 manifest 里，`rig` 留空对象以兼容旧读取路径）；`character_layers` 每张图一行，`layer_id` 用 `rest`、`restClosed`、`source`、`background`。
- 浏览器版 IndexedDB 同理。
- `CharacterRecord` 改成可辨识联合类型：`{ manifest: CharacterManifest(v1) ... } | { manifest: AvatarPackV2 ... }`，读取时按 `formatVersion` 分支。
- 版本：`formatVersion` 管文件格式，`provenance.pipelineVersion` 管生成算法。旧 v1 角色：列表里标"旧版"，提供"用这张图重新做"按钮——用 `composeRecordCanvas()` 合成出完整立绘，作为新流水线的输入；旧数据在重做前不删除。

### C.7 运行时模块

新目录 `src/services/face25d/`，按"纯计算"与"带浏览器 API"分开，纯计算部分在 vitest（node）里可测。

```
face25d/
  pack.ts            AvatarPackV2 类型、zod schema、默认值、v1 判断
  normalize.ts       导入、EXIF、缩放、抠图调度
  detect/
    mediapipe.ts     landmarks → FaceShapes
    animeFit.ts      点选 → 眼眶吸附、瞳孔椭圆拟合、嘴角/眉毛建议
  derive/
    bodyParams.ts    FaceShapes + 前景遮罩 → body 段（CX、NECK、B、s）
    hairWeights.ts   头发遮罩 → 顶点权重
    colors.ts        取色
  closedEyes.ts      生成、贴回、校验、程序化回退
  runtime/
    eyes.ts          buildEyeLayers / placeEyes（从 watermelon 直接移植）
    mouth.ts         wipePlate / drawMouth
    brows.ts         warpBrows
    bodyMesh.ts      网格、bodyAt、deform（纯函数）
    motion.ts        呼吸、说话动作、头部弹簧、头发弹簧、眨眼调度（纯状态机）
    expressions.ts   表情参数与过渡
    renderer.ts      WebGL1 网格渲染（移植 watermelon 的着色器，图片尺寸参数化）
    FaceRuntime.ts   编排：挂载、每帧合成、对外接口
src/services/audio/openTrack.ts    整段与流式两种口型轨道
src/components/stage/FaceStage.vue
src/components/create/LandmarkEditor.vue
src/components/create/HairBrush.vue（第三阶段）
```

接口草案：

```ts
// runtime/eyes.ts —— 只依赖 ImageData，无 DOM
export interface EyeLayers { x0: number; y0: number; w: number; h: number
  open: Float32Array; white: Float32Array; irisPx: Float32Array }
export function buildEyeLayers(src: ImageData, shape: EyeShape, reach: { x: number; y: number }): EyeLayers
export function placeEyes(target: ImageData /* 整图或局部 */, eyes: EyeLayers[], dx: number, dy: number): void

// runtime/mouth.ts
export function wipePlate(src: ImageData, mouth: AvatarPackV2['mouth']): ImageData
export function drawMouth(g: CanvasRenderingContext2D, mouth: AvatarPackV2['mouth'],
  open: number, opts?: { smile?: number }): void

// runtime/brows.ts
export function warpBrows(target: ImageData, brows: BrowShape[], dy: number): void

// runtime/bodyMesh.ts
export interface BodyMesh { cols: number; rows: number; rest: Float32Array; uv: Float32Array
  indices: Uint16Array | Uint32Array; hair: Float32Array }
export interface Pose { ax: number; ay: number; az: number; breath: number; bodyYaw: number
  bodyRoll: number; hairX: number; t: number; lookX: number; lookY: number }
export function createBodyMesh(image: { width: number; height: number }, body: AvatarPackV2['body']): BodyMesh
export function deform(mesh: BodyMesh, body: AvatarPackV2['body'], pose: Pose, out: Float32Array): void

// runtime/motion.ts —— 输入时间、张嘴程度、鼠标，输出 Pose 与是否闭眼
export class MotionState {
  constructor(seed?: number, tuning?: Partial<MotionTuning>)
  setLookTarget(x: number, y: number): void       // -1..1
  step(dt: number, open: number): { pose: Pose; eyesClosed: boolean }
  blinkNow(): void
}

// runtime/FaceRuntime.ts
export interface FaceRuntime {
  setLookTarget(x: number, y: number): void
  setMouthOpen(value: number): void               // 0..1，每帧由音频喂入
  setExpression(id: 'neutral' | 'smile' | 'shy', weight?: number): void
  blink(): void
  freeze(pose: Partial<Pose> | null): void        // 截图/测试用，对应 watermelon 的 window.__pose
  resize(): void
  destroy(): void
}
export async function createFaceRuntime(canvas: HTMLCanvasElement, pack: AvatarPackV2,
  images: { rest: ImageBitmap; restClosed: ImageBitmap; background?: ImageBitmap }): Promise<FaceRuntime>

// audio/openTrack.ts
export function openTrack(samples: Float32Array, rate: number): Float32Array   // = speechDrive.levelTrack + 提前 3 帧
export function sampleTrack(track: Float32Array, seconds: number): number
export class StreamingOpenTrack {
  constructor(rate: number, opts?: { span?: number; lead?: number; refPrior?: number })
  push(samples: Float32Array): void
  /** 播放位置 seconds 处的张嘴程度；所需样本未到时返回因果近似值 */
  at(seconds: number): number
  /** 本次会话学到的参考响度，可存为该音色的先验 */
  reference(): number
}
```

每帧顺序（`FaceRuntime` 内部，与 watermelon 的 `frame()` + `upload()` 一致）：

```
motion.step(dt, open) → 选底板（rest / rest-closed / wiped / wiped-closed）
→ 说话时 drawMouth → 睁眼时 warpBrows + placeEyes → 表情叠加（腮红）
→ 上传纹理 → deform(pose) → 绘制
```

**接入 TTS 与播放**

- 非流式（`SpeechPlayer.play()`）：解码后 `openTrack(channel, rate)`，`openness()` 返回 `sampleTrack(track, ctx.currentTime − startedAt)`。删掉 `computeEnvelope`、`analyzeMouthShapes`、`speechTracks` 三套并行分析。
- 流式（`PcmStreamPlayer`）：
  - 现状问题：每块都对全部样本重算 `speechTracks()`（平方复杂度）；`levelTrack` 的 90 分位参考值和 ±10 帧居中均值都需要"未来"数据，重算时已播部分会被改写。
  - `StreamingOpenTrack` 做法：
    1. 带通滤波器状态跨块保留，逐样本累计 10ms 能量帧（与 `levelTrack` 前半段相同，增量完成）。
    2. 参考响度：用"有声帧"的对数直方图（64 档，指数衰减，半衰期约 3 秒）实时估计 90 分位；会话开始时用先验值（该音色上次会话结束时的 `reference()`，存在设置里；首次用前 300ms 的最大值 × 0.8），避免开头一两个音节张不开。
    3. 局部对比的居中均值窗口从 ±10 帧缩到 ±7 帧（±70ms），缓动与 `levelTrack` 一致。
    4. 第 i 帧在收到第 i+7 帧的样本后定稿；嘴提前 30ms，所以播放位置 t 需要 t + 100ms 之前的样本。
  - 播放侧：`PcmStreamPlayer` 的首块预缓冲 `PREBUFFER_SECONDS` 从 0.06 调到 0.10，使播放始终比收到的样本晚至少 100ms；输出延迟补偿改用 `ctx.outputLatency`（可用时），否则沿用 `OUTPUT_LEAD_MS = 80`。网络抖动导致所需样本未到时，`at()` 返回只用已到样本的因果近似（`level × 0.6` 加缓动），不会卡住。
  - 这样增加的延迟约 40ms（相对现在的 60ms 预缓冲），人耳感觉不到。
- `SpeechQueue` 对外只暴露 `openness(): number`。`CharacterView` 的循环简化为每帧 `stage.setMouthOpen(speech.openness())`。

**性能**：第一版沿用 CPU 合成（每帧约 2～5ms，1024 图）。后续优化：把 `white`、`irisPx`、`open` 存成纹理，眼睛合成在片元着色器里做；嘴画在一张 256×256 的小画布上作为第二张纹理贴到嘴的位置；这样每帧不再上传整图。

### C.8 表情（最小可行设计）

全部程序化，参数连续、250ms 缓动过渡，可与说话叠加：

```ts
interface ExpressionParams {
  smile: { cornerLift: number; cheekLift: number; eyeSquint: number }    // 像素/比例，默认按 s 推算
  shy: { blushColor: string; blushAlpha: number; blushRadius: number; lookDown: number; headTilt: number }
}
```

- **害羞**：
  - 腮红：在两眼下方（眼眶下沿下方 0.3 倍眼距、向外偏 0.1 倍眼距）各画一个横椭圆径向渐变（半宽 0.35 倍眼眶宽，颜色为皮肤色与粉红混合，`multiply` 混合，透明度 0.35 × 权重）。二次元可选再叠 3～4 条斜线（日式腮红）。
  - 动作：视线自动偏下偏外（`lookDown`），头部 roll 3°～5°，眨眼间隔缩短 30%，说话时点头幅度减半。
  - 眼型：上睑略下压。实现为"眼眶多边形上沿下移 10%～15%"并在被盖住的部分画睫毛色（复用闭眼回退里的睫毛线绘制）。效果不好时可退回只用腮红和动作。
- **微笑**：
  - 闭嘴时：用 `wipePlate` 抹掉原嘴线，画一条两端上扬的弧线（嘴线色），嘴角上抬 `cornerLift`（默认 0.12D）。
  - 说话时：`drawMouth()` 增加 `smile` 参数，上唇曲线两端随之上抬，口腔形状变成"上弧更平、下弧更圆"。
  - 脸颊：网格在两侧脸颊（嘴角外上方）局部上推 `cheekLift`（1～2px × `s/230`）。
  - 眼睛：轻微眯眼（上睑下压 10%）。"眼睛弯成月牙"程序化做不好，作为可选项：用与闭眼相同的局部编辑流程生成一张 `smile-eyes.png`，表情权重 > 0.6 时以眨眼方式切换（不做半透明叠化，避免重影）。成本 1 次编辑调用。
- 表情来源：角色页手动按钮；聊天回复可让对话模型输出 `[smile]`、`[shy]` 标签（`services/chat/persona.ts` 的 `stripForSpeech` 一并剥掉），这一点留到最后阶段。

### C.9 耗时与成本

| 步骤 | 位置 | 耗时 | 费用 |
|---|---|---|---|
| 导入、规范化 | 本地 | <100ms | 0 |
| MediaPipe 初始化（首次） | 本地 wasm/GPU | 0.3～1s | 0 |
| MediaPipe 检测 | 本地 | 30～100ms | 0 |
| 二次元自动拟合 | 本地 | 每只眼 10～30ms | 0 |
| 抠图 RMBG-1.4 | 本地 wasm | 1～4s（首次加载模型更久） | 0 |
| 多类分割（头发） | 本地 | 50～150ms | 0 |
| k-means 头发、网格参数、取色 | 本地 | <50ms | 0 |
| `buildEyeLayers` | 本地 | 每只眼 10～40ms | 0 |
| **闭眼图生成** | 图像供应商编辑接口 | 每次 10～60s，含重试最多 2 次 | 每次约几分钱到几毛钱（按所用模型计价，需按实际供应商确认） |
| 微笑眼（可选） | 图像供应商 | 同上 | 同上 |
| TTS | 语音供应商 | 流式首包 0.3～1s | 按字符计费，与现在相同 |
| 每帧渲染 | 本地 | 2～5ms（CPU 合成版） | 0 |
| 口型轨道 | 本地 | 整段 10 秒约 20ms；流式每块 <1ms | 0 |

对比现状：现在一次创建要文生图 1 次 + 口腔编辑 1 次 + 嘴型贴图 4 次 + 可选分部精修若干次 + 多模态审图 1 次；新流程（选图）只需闭眼 1 次。

---

## D. 分阶段重构计划

原则：新流程与旧流程并行，旧代码在新流程成为默认之前不删除（第 0 阶段只删明确已否决、无人引用的东西）。每个阶段结束时 `npm run typecheck` 和 `npm run test:unit` 通过。

### 阶段 0：清理零风险遗留（半天）

- 删除：`src/services/audio/speechMouth.ts`、`tests/unit/speech-mouth.test.ts`、`pinyin-pro` 依赖；`scripts/autorig/`、`agnes_video.py`、`green_screen.py`、`scripts/__pycache__/`；`docs/previews/_check*`、`_frames`、`_mouth`、`_shake`；把 `experiments/vrm-demo/` 移出仓库。
- 把 `public/demo-pack/speech.mp3` 复制到 `public/samples/speech.mp3`（`watermelon.html` 改引用新路径）。
- 验收：应用照常启动，现有测试全过。
- 风险：几乎没有。`DemoRecordView` 和 demo-pack 暂留到阶段 5，以免影响可能的对外演示。

### 阶段 1：桌面里跑通"选图 → 标点 → 闭眼 → 播放音频说话"（3～5 天）

- 新增：
  - `face25d/runtime/*`：从 `watermelon.html` 逐函数移植为 TypeScript，常量改为读角色包（图片尺寸参数化）。`bodyParams` 先用"由 `FaceShapes` 推 CX/NECK/s、B = 图片底边"的简单版本，头发权重先用多类分割或"无头发摆动"。
  - `face25d/pack.ts`（类型 + zod）、`face25d/detect/mediapipe.ts`（真人自动）、`face25d/closedEyes.ts`（生成 + 贴回 + 程序化回退 + 上传）。
  - `audio/openTrack.ts`（整段版，导出 `speechDrive.levelTrack`）。
  - `components/create/LandmarkEditor.vue`（手动点选 + 拖点 + 放大窗；二次元在本阶段先只做手动 4+4+2 点和瞳孔椭圆拖拽，不做自动吸附）。
  - `components/stage/FaceStage.vue`、新页面 `views/CreateFromImageView.vue`，路由 `/create/image`；首页"新建角色"处加入口。
  - 测试素材：`tests/fixtures/watermelon/`（rest.png、rest-closed.png、`watermelon.pack.json`，把 watermelon 的手标坐标写进包里）。
- 页面流程：选图 → 自动/手动标点（右侧实时预览视线跟随与张嘴滑块）→ 生成闭眼图（展示结果，可重试/用程序化/上传）→ 选择本地音频文件或 `samples/speech.mp3` 播放，角色说话、眨眼、晃动。本阶段不保存。
- 不改：旧 `CreateView`、`CharacterView`、`StageRuntime`。
- 验收：
  - 载入 watermelon 夹具包，`FaceStage` 与 `watermelon.html` 在 `#still` 冻结姿态下截图逐像素差异 < 1%（Playwright 已是开发依赖）。
  - 一张真人照片：自动标点无需修改即可看到瞳孔在眼眶内移动、不露白边；闭眼图生成成功或回退可用。
  - 一张二次元立绘：手动标点约 1 分钟内完成，效果与西瓜相当。
  - 单元测试：`buildEyeLayers`（合成的圆形瞳孔图，移动后原位置无残留暗环）、`openTrack`（与 `speech-drive.test.ts` 同样的音调用例）、MediaPipe 映射（固定 478 点输入 → 期望多边形）、`closedEyes` 校验函数。
- 风险：供应商参考图编辑把眼型改大或画风漂移 → 依靠"只贴回蒙版内"和校验兜底；MediaPipe 对侧脸、刘海遮眼失败 → 进入手动。

### 阶段 2：保存与角色页说话（3～4 天）

- 改动：`types/character.ts` 改为 v1/v2 联合类型；`storage/recordTransfer.ts`、`characterRepo.ts`、`useCharacterStore.ts` 支持 v2（Rust 端不改）；`pack/exportZip.ts`、`importZip.ts` 支持 v2。
- `CharacterView.vue`：按 `formatVersion` 选择 `FaceStage` 或旧 `AvatarStage`；v2 的说话循环改为 `setMouthOpen(speech.openness())`。
- 音频：`SpeechQueue.openness()`；`SpeechPlayer` 走 `openTrack`；新增 `StreamingOpenTrack` 替换 `PcmStreamPlayer` 中的重算逻辑，预缓冲调到 100ms，音色参考响度先验存设置。
- `CreateFromImageView` 增加"人设与声音"步骤（复用 `CreateView` 第 4 步的表单片段，可抽成组件）和保存。
- 验收：新建的 v2 角色出现在首页列表，进入角色页可聊天，TTS（非流式与 Fish 流式）说话时嘴形跟随声音；Fish 流式下前两个音节也能张开；重启应用后角色仍在；导出再导入 ZIP 一致。测试：`StreamingOpenTrack` 与整段 `openTrack` 在同一音频上的结果差异（平均绝对误差 < 0.08）、分块大小不同结果一致、v2 存取往返。
- 风险：流式参考响度先验不准导致开头张嘴偏小 → 首次会话用前 300ms 估计，并允许在设置里调"口型灵敏度"。

### 阶段 3：减少人工（4～6 天）

- 新增：`detect/animeFit.ts`（瞳孔椭圆拟合、眼眶吸附、嘴角与眉毛建议）、`derive/hairWeights.ts`（分割 / k-means / 回退）与 `HairBrush.vue`、`derive/bodyParams.ts` 完整版（前景遮罩求 B、肩线）、`derive/colors.ts`、规范化里的抠图与背景选择。
- 确认界面增加：头身分界线拖动、头发刷、色块编辑、"视线推到四角"检查。
- 验收：准备 10 张测试图（5 张二次元、5 张真人，放 `tests/fixtures/`）：真人全部无需修改；二次元在只点 10 下的情况下，自动拟合后需要拖动的点平均不超过 3 个；有背景的照片头动时背景不变形。取色在西瓜上落在期望区间内。
- 风险：二次元画风差异大，Otsu 阈值在异色瞳、深色眼白、发光瞳孔上失败 → 保留手动拖椭圆兜底，失败样例收集进夹具。

### 阶段 4：表情（2～3 天）

- 新增 `runtime/expressions.ts`；`drawMouth` 增加 `smile`；腮红、眼睑下压、脸颊上推；可选生成"微笑眼"（复用 `closedEyes.ts` 的流程，换提示词）。
- 角色页加表情按钮；可选：聊天回复里的 `[smile]`/`[shy]` 标签。
- 验收：说话中切换表情无跳变；微笑时说话嘴角保持上扬；害羞的腮红在不同肤色上不发灰。
- 风险：程序化眼睑下压在某些画风下显假 → 默认只开腮红和动作，眼型变化作为开关。

### 阶段 5：新流程设为默认，下线旧路线（2～3 天）

- `/create` 指向新页面；旧 `CreateView.vue` 的文生图部分抽成"用文字生成一张图"的小组件，生成结果进入新流水线。
- 旧 v1 角色：列表标"旧版"，提供"用这张图重新做"（`composeRecordCanvas()` 合成后进入新流水线；该函数在删除 `compose.ts` 前先移到迁移模块）。
- 删除：`render/StageRuntime.ts`、`faceVariants.ts`、`layerVisibility.ts`、`mouthDeform.ts`、`components/stage/AvatarStage.vue`；`imaging/layers.ts`、`mouthCavity.ts`、`compose.ts`（可复用函数已迁走）；`rig/buildRig.ts`、`types/rig.ts`；`cv/upsample.ts`、`cv/geometry.ts` 中的拆层部分；`agent/generateMouthStates.ts`、`openMouthReference.ts`、`redrawPart.ts`、`redrawPlan.ts`、`reviewCharacter.ts`（审图是否保留待定）、`createCharacter.ts` 的拆层部分；`audio/mouthStates.ts`、`viseme.ts`、`envelope.ts`、`speechDrive.ts` 的 `MouthDrive/vowelTrack`；`pack/exportPsd.ts`；`views/DemoRecordView.vue` 与路由；`public/demo-pack/`；`scripts/record-demo.mjs`、`gen-mouth-xiaoli.mjs`、`gen-turn-and-speech.mjs`；依赖 `pixi.js`、`ag-psd`；对应单元测试；`CharacterEditView` 的口型模式下拉框与 `persona.voice.visemeMode`。
- 验收：`rg "pixi|mouthStates|viseme|buildRig|exportPsd"` 在 src/ 无结果；打包体积下降；全部测试通过；旧角色可打开（只读或重做）。
- 风险：用户已有 v1 角色依赖旧运行时 → 保留"只读查看"需要旧运行时，所以建议直接"重做"而不是保留旧渲染；需要用户拍板（见下）。

### 阶段 6：性能与打磨（按需）

- 眼睛与嘴的合成移到着色器，去掉每帧整图上传；高分辨率（1536）支持。
- "保留原背景"模式。
- 角色页的鼠标跟随在窗口外时缓慢回中；空闲动作库（偶尔看向别处、轻叹气）。

---

## E. 需要用户拍板的决策

1. 新运行时用原生 WebGL（直接移植 watermelon，零依赖）还是继续用 pixi.js？建议原生 WebGL，旧运行时下线后可去掉 pixi。
2. 背景默认处理：抠图后放在纯色/自选背景上（建议），还是默认保留原图背景（头动会拉扯背景，需要额外补背景）？
3. 旧 v1 角色怎么处理：只提供"用这张图重新做"（建议，旧运行时可整体删除），还是保留只读查看（需保留 pixi 和 `StageRuntime`）？
4. 文生图入口是否保留：保留为"用文字生成一张图"的可选入口，还是创建流程只接受用户选图？
5. 二次元标点的默认交互：每只眼点 4 下 + 嘴角 2 下（稳），还是每只眼点 1 下瞳孔中心、其余自动（快但失败率高）？
6. 闭眼图生成失败时默认用程序化闭眼自动继续，还是停下来让用户选择（重试 / 程序化 / 上传）？
7. 规范化尺寸：长边 1024（与西瓜一致、性能稳）还是 1536（更清晰，CPU 合成每帧更贵，需要阶段 6 的着色器优化）？
8. 多模态审图（`reviewCharacter.ts`）、分部重绘在新流程里是否还需要？建议下线。
9. "微笑眼"是否允许额外调用一次图像编辑（多一次费用与等待），还是表情只用程序化效果？
10. 流式说话增加约 40ms 播放延迟以换取更准的口型，是否接受？

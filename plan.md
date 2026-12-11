# OpenFilm × Open Canvas 结合详细设计

> 版本：v1（设计稿）
> 日期：2026-11-26
> 涉及仓库：
> - `openfilm/`（v0.4.1，开源 AI 视频智能体 + 编辑器，详见同目录 `openfilm/review.md`）
> - `open-canvas/`（v0.1.0 alpha，local-first 工作流画布，BYOK 媒体生成）
> 本文是设计文档，未落地任何代码改动。

---

## 1. 背景与结合动机

### 1.1 两个项目各自解决什么

| | OpenFilm | Open Canvas |
| --- | --- | --- |
| 核心问题 | **成片组装**：把镜头、素材、声音剪成一部可渲染、可手改的片子 | **素材生成**：在节点画布上用 AI 服务逐节点生成 text / image / video / audio |
| 载体 | `film.html`（轨道 + 片段 + CSS），镜头是 `frame(t)` 网页 | `SerializedCanvasGraph`（nodes + edges JSON），`@xyflow/react` 白板 |
| 执行 | playwright 逐帧 + ffmpeg 编码；本地 AI（ASR/抠图/美颜） | Next.js API Route 调 BYOK provider（Cyberbara / OpenRouter / Replicate / openai-compatible），任务轮询 |
| 持久化 | 项目文件夹（film.html + assets/ + .film/） | `data/open-canvas-db.json` 单文件 JSON |
| 智能体 | 一等公民：skill + CLI + ACP chat，agent 与人在同一份 film 上协作 | 暂无 agent 接入，人手动逐节点执行 |
| 生态 | 插件协议（workbench / skill / bin 命令 / MCP 连接器） | provider adapter 可替换，Phase 2 计划抽 canvas-core 包 |

### 1.2 互补关系（结合的天然接缝）

两者恰好覆盖视频生产流水线的上下游，且**几乎没有功能重叠的冲突**：

```
创意/脚本 ──► 分镜素材生成 ──► 组装/剪辑/调色/字幕 ──► 成片渲染 ──► 分发
              ▲                    ▲                    ▲
         Open Canvas           OpenFilm             OpenFilm
        （生成工作流）        （edit/color 编辑器）    （render 引擎）
```

- OpenFilm 自带的 canvas 编辑器是「构思白板」（笔记/素材并排、逐个生成后送时间线），但**没有节点图驱动的生成工作流**（上游输出自动注入下游、scene 推断、多 provider 路由）——这正是 Open Canvas 的强项；
- Open Canvas 生成的一堆 media 节点**没有下游**：不能剪、不能配乐、不能出成片——这正是 OpenFilm 的强项；
- 技术栈高度兼容：双方都是 React 19 + Tailwind 4 + zustand + @xyflow/react 12 + zod 4 + Node 22，UI 与类型可以互通。

### 1.3 结合目标

1. 用户在 Open Canvas 里生成/上传的素材，**一键（或一句话）进入 OpenFilm 时间线**；
2. OpenFilm 渲染的成片，能**回流为 Canvas 的 video 节点**继续迭代（生成 → 剪辑 → 再生成的闭环）；
3. 编程智能体（Claude Code / Codex / 内置 Pi）能**端到端驱动整条流水线**：写脚本 → 画布生成镜头 → 组装 film.html → render 出片；
4. 遵守双方各自的不变量：
   - OpenFilm：**影片永不依赖插件**（插件写入的必须是标准 HTML/CSS/项目文件）；人的 overrides 不被覆盖；
   - Open Canvas：**local-first + BYOK**（密钥只留本地，不依赖登录/credits/云数据库）。

---

## 2. 集成形态决策

### 2.1 推荐方案：Open Canvas 作为 OpenFilm 的 workbench 插件（方案 A）

OpenFilm 插件协议原生支持三种 workbench 形态（`packages/openfilm/plugins/README.md`）：

| 形态 | 机制 | 适配成本 |
| --- | --- | --- |
| `browser` custom element | UI 编译成注入 Studio 页面的自定义元素 | 高：Open Canvas 是完整 Next.js 应用（API Routes + 中间件 + i18n），无法降级为纯前端元素 |
| **`scripts.start` 子进程** | 插件目录内起服务，监听 `PORT`（127.0.0.1），注入 `OPENFILM_PROJECT` | **低：Next.js 应用原样运行，只需感知两个环境变量** |
| `index.html` iframe | 静态页 + `?project=` | 不适用：需要服务端执行路由 |

**选 `scripts.start`**：Open Canvas 以完整 Next 应用作为插件子进程运行，Studio 用 iframe 承载其页面；同时插件带 `bin` 命令与 `SKILL.md`，让智能体也能不打开 UI 就驱动画布。

### 2.2 备选方案（简述，不推荐）

- **方案 B：合并 monorepo，Canvas 重写为 Studio 内置编辑器**。体验最一体化，但要把 Next API Routes 全部迁到 Studio 手写 HTTP 服务、放弃 Open Canvas 独立 fork 价值，工作量最大，且违反「官方编辑器与社区插件同机制」的对等性。留作 P3 远期可选。
- **方案 C：仅做松耦合文件交换（导出 JSON → 手动导入）**。零集成成本但没有任何实时协作，不满足目标 1–3，仅作为 P0 的降级兜底。

### 2.3 方案 A 的关键约束

- 插件关闭/未安装时，已生成的 film.html **照常播放与渲染**（素材已实体化为项目文件，见 §5）；
- Canvas 的图数据、运行记录属于「编辑器自己的状态」，存插件私有目录，**不进 film.html**（符合 SPEC：编辑器状态住 `.film/` 或自己的文件夹）；
- BYOK 密钥留在 Open Canvas 自己的存储里，**不写入项目文件夹、不进 git、不进 agent 上下文**。

---

## 3. 总体架构

```
┌────────────────────────────  OpenFilm 桌面版 / Studio  ────────────────────────────┐
│                                                                                   │
│  ┌─────────────┐   ACP    ┌──────────────────────────────────────────────┐          │
│  │  Chat 面板   │◄────────►│  Claude Code / Codex / 内置 Pi                │          │
│  │ (lexical)   │          │  skills: film / media / flow(新增)            │          │
│  └─────────────┘          └───────┬──────────────────────────────────────┘          │
│                                   │ openfilm CLI + openfilm flow <cmd>              │
│  ┌────────────────────────────────▼─────────────────────────────────────┐          │
│  │ Studio Server (纯 Node, studio/server)                                │          │
│  │  ├─ plugin-programs: 启动 flow 插件子进程 (PORT, OPENFILM_PROJECT)      │          │
│  │  ├─ film.mjs / ops.mjs: 写 film.html（唯一合法写入方之一）               │          │
│  │  └─ media-library / media-reconnect: 素材指纹与重连                     │          │
│  └───────┬──────────────────────────────────────────────┬───────────────┘          │
│          │ iframe (workbench)                            │ 项目文件夹                │
│  ┌───────▼───────────────────────────┐    ┌──────────────▼──────────────────┐       │
│  │ Open Canvas (Next.js 子进程)       │    │ <project>/                      │       │
│  │  ├─ CanvasStudioShell (@xyflow)   │    │  ├─ film.html                   │       │
│  │  ├─ API: graph / execute / runs   │◄──►│  ├─ assets/…(实体化素材)         │       │
│  │  ├─ local-canvas-runner (BYOK)    │    │  ├─ scenes/…(镜头网页)           │       │
│  │  └─ data: .film/flow/canvas.json  │    │  └─ .film/flow/                 │       │
│  └───────┬───────────────────────────┘    │      ├─ canvas.json (图+运行记录)│       │
│          │ BYOK (密钥仅存本机)              │      ├─ handoff.json (交接清单)  │       │
│          ▼                                │      └─ settings.json (非密钥)  │       │
│   Cyberbara / OpenRouter / Replicate      └─────────────────────────────────┘       │
│   / openai-compatible / S3(可选)                                                     │
└───────────────────────────────────────────────────────────────────────────────────┘
```

三条集成通道：

| 通道 | 方向 | 机制 |
| --- | --- | --- |
| ① 素材交接（Handoff） | Canvas → Film | 节点产物实体化到 `assets/`，按交接清单生成/更新 film.html 片段 |
| ② 成片回流（Return） | Film → Canvas | render 产物注册为 Canvas video 节点（source: generated, 本地 URL） |
| ③ 智能体编排 | Agent ↔ 双方 | `flow` skill + `openfilm flow` 子命令，agent 可无 UI 驱动画布执行与交接 |

---

## 4. 数据契约

### 4.1 交接清单 `handoff.json`（新增，插件私有）

Canvas 节点产物与 film 片段之间的**唯一映射事实源**。放在 `.film/flow/handoff.json`，由插件维护，Studio/agent 只读。

```ts
/** .film/flow/handoff.json */
interface FlowHandoff {
  version: 1;
  items: HandoffItem[];
}

interface HandoffItem {
  /** Canvas 节点 id（SerializedCanvasNode.id） */
  nodeId: string;
  /** 节点类型 */
  nodeType: 'image' | 'video' | 'audio' | 'text';
  /** 产物在节点历史中的索引（imageOutputs / videoHistory），锁定具体一版 */
  outputIndex: number;
  /** 产物内容指纹（复用 openfilm media-fingerprint 的 sha256），版本变更检测 */
  fingerprint: string;
  /** 实体化后的项目相对路径，如 assets/flow/shot-03.mp4 */
  projectPath: string;
  /** 原始来源（远端 URL 或上传 URL），仅溯源用，渲染不依赖 */
  originUrl: string | null;
  /** 交接目标：film.html 中的片段 id；null = 已入库未上轨 */
  clipId: string | null;
  /** 上轨时的建议参数（agent/人可改，改后以 film.html 为准） */
  placement?: {
    track: number;        // section 序号，0 起
    at?: number;          // 秒；缺省 = 顺排到该轨末尾
    durationSec?: number; // image/text 必填（静帧无时长）
  };
  /** text 节点专用：交接为字幕轨 cue 还是镜头页内容 */
  textRole?: 'caption' | 'page-content';
  handedOffAt: string;    // ISO
}
```

规则：
- **同一 nodeId + outputIndex 幂等**：重复交接不产生重复文件/片段，只更新 fingerprint 与 clip 的 `src`；
- 节点重新生成后 outputIndex 变化 → 视为新 item；旧 item 保留（旧素材可能仍在片中被使用），由人/agent 决定是否替换 clip `src`；
- **film.html 永远是剪辑事实源**：handoff 只记录「投过什么」，片段后续的 trim/移动/overrides 一概不回写 Canvas。

### 4.2 节点产物 → film 片段映射

| Canvas 节点 | 产物 | film.html 目标 | 说明 |
| --- | --- | --- | --- |
| image | imageOutputs[i].url | `<img src="assets/flow/xxx.png#t=0,4" at=…>` | 静帧必须给 `#t=0,length`（SPEC 要求）；默认 4s，可指定 |
| video | videoHistory[i].url | `<video src="assets/flow/xxx.mp4" at=…>` | 保留原声；`speed/volume` 默认 1 |
| audio | audio.url | `<audio src="assets/flow/xxx.mp3">` | 音乐/配音；配音同时触发 §5.4 字幕链路 |
| text | plainText | 二选一：`textRole=caption` → WebVTT cue 追加到字幕轨；`textRole=page-content` → 交给 agent 写镜头页 | text 不直接成为片段 |
| note | noteHtml | 不上轨 | 仅作为 agent 上下文（脚本/分镜说明） |

### 4.3 回流契约（Film → Canvas）

复用 Canvas 现有 `CanvasNodeMedia`，不新增节点类型（P0/P1）：

```ts
// render 完成后，插件调用 Canvas 本地 API 创建/更新节点
{
  nodeType: 'video',
  data: {
    title: '成片 · <项目名> · <时间戳>',
    video: {
      url: '/api/media/proxy?src=<项目内相对路径>',  // 由 Canvas 子进程代理读项目文件
      source: 'generated',
      durationSec: <film 时长>,
    },
    inputMode: 'generate',
    status: 'success',
  }
}
```

P2 再引入真正的 `film` 节点类型（见 §8）。

### 4.4 类型共享

新增桥接包 `packages/flow-bridge`（或在插件目录内 `bridge/types.ts` 单文件起步），内容即 §4.1–4.3 的 TS 类型 + zod schema。两侧共同点：
- OpenFilm 侧以 `.d.mts` + JSDoc 引用（遵循其后端惯例）；
- Open Canvas 侧直接 import TS + zod 校验（遵循其 API Route 惯例）。
- 契约测试双端各跑一份（对齐 openfilm 的 `packages/shared/contract.test.ts` 做法）。

---

## 5. 子系统详细设计

### 5.1 OpenFilm 插件 `flow`（新增 `openfilm/plugins/flow/`）

```
plugins/flow/
├── SKILL.md            # 教 agent：画布是什么、如何执行节点、如何交接、如何回流
├── openfilm.json       # title/summary/icon 多语言；category: "material"；requires: ["film","media"]
├── package.json        # scripts.start: "node server.mjs"；bin: { "flow": "bin/flow.mjs" }
├── server.mjs          # 启动器：定位 open-canvas 应用 → next start -p $PORT
├── bin/flow.mjs        # CLI 子命令（见下）
├── bridge/             # §4 契约 + 交接执行器（实体化、写 handoff、调 Studio ops 上轨）
└── app/                # Open Canvas 应用本体（构建产物或 git submodule，见 §7）
```

**openfilm.json 要点**：
- `category: "material"`（素材生成属于「做片子的原料」阶段，社区窗口按制片顺序排列）；
- `requires: ["film", "media"]`：agent 先读基础 skill 再读 flow skill，flow skill 不重复 film.html 写法；
- `cost: "generation"`（使用会产生付费服务调用）；
- 声明 `tab`（素材库抽屉加一个「工作流」页签）+ workbench 双形态，同一 iframe 页面。

**`openfilm flow` 子命令**（供 agent 与终端用户）：

| 命令 | 行为 |
| --- | --- |
| `openfilm flow list` | 列出当前项目画布的节点：id、类型、标题、状态、最新产物有无 |
| `openfilm flow run <nodeId> [--wait]` | 触发节点执行（走 Canvas 本地 execute 路由）；`--wait` 轮询到 success/error |
| `openfilm flow send <nodeId> [--index i] [--track n] [--at s] [--duration d]` | 交接：实体化产物 → 写 handoff → 生成/更新 film.html 片段 |
| `openfilm flow send --all-ready [--order topo]` | 批量交接所有 success 且未上轨的媒体节点，按图拓扑序顺排 |
| `openfilm flow return <file> [--node id]` | 回流：把项目内视频（如 render 产物）注册为 Canvas video 节点 |
| `openfilm flow status` | 子进程健康、画布节点统计、handoff 摘要 |

CLI 实现方式：HTTP 调 Canvas 子进程的本地 API（子进程未起时由 `flow status/run` 自动拉起，复用 Studio 的 plugin-program-run 生命周期，不另造进程管理）。

**写 film.html 的边界**：插件**不直接改 film.html**。上轨动作通过 Studio server 既有 ops 接口完成（`studio/server/ops.mjs` 一族是编辑器写片段的正规通道），保证：
- 严格解析/毫秒取整/轨道不重叠等 SPEC 约束由 host 统一执行；
- 不触碰任何已有片段的 `overrides`；
- Studio 打开时界面实时刷新（watch 机制已有）。

### 5.2 Open Canvas 侧改造（最小侵入）

按「插件宿主模式」增加一个运行模式，独立运行行为完全不变：

1. **环境感知**（新增 `lib/host-mode.ts`）：
   - `OPENFILM_PROJECT` 存在 → 宿主模式：
     - 数据目录从 `process.cwd()/data` 改为 `$OPENFILM_PROJECT/.film/flow/`（改 `shared/models/local-canvas-store.ts` 的 `DATA_DIR` 解析，一处函数化）；
     - 每个项目一张画布（默认 canvasId 固定 `project`），列表页隐藏或降级为单画布视图；
     - 顶部导航隐藏 landing/列表入口，保留 Providers、导入导出。
   - 端口用 `PORT`（`next start -p $PORT`），host 绑定 127.0.0.1。
2. **产物实体化下载器**（新增 `lib/materialize.ts`）：
   - 输入远端 URL（Cyberbara/Replicate 产物通常是带签名的临时 URL，**会过期**——这是必须实体化的核心原因）；
   - 下载到 `$OPENFILM_PROJECT/assets/flow/<nodeId>-<index>-<hash8>.<ext>`，原子写（tmp + rename）；
   - 返回项目相对路径 + sha256；同名同指纹跳过（幂等）。
3. **「Send to Film」按钮**（`shared/blocks/canvas/canvas-media-control.tsx` 加一个动作）：
   - 宿主模式下媒体节点菜单出现「送上时间线」；点击调插件 bridge 的交接 API；
   - 独立模式下不渲染该按钮。
4. **本地产物读取路由**（新增 `app/api/project-media/route.ts`）：
   - 宿主模式下按相对路径读 `$OPENFILM_PROJECT` 内文件（严格路径校验防穿越，仅允许项目根内、拒绝 `..` 与符号链接逃逸）；
   - 供 iframe 内预览已实体化素材与回流成片。
5. **密钥存储加固**：宿主模式下 provider settings 不再写浏览器 cookie（iframe 跨源 SameSite 不可靠，见 §5.5），改为落 `.film/flow/settings.json` 的**加密文件**（key 存 OS keychain，macOS `security` / Windows DPAPI；拿不到 keychain 时降级为 0600 权限文件并在 UI 明示）。cookie 路径仅独立模式保留。

### 5.3 素材交接执行器（bridge/handoff.mjs，插件内）

`send` 的完整步骤（每步幂等、可重入）：

```
1. 读 Canvas API 拿节点产物 URL + 元数据（duration/size/mime）
2. materialize：下载 → assets/flow/…（§5.2.2）
3. 调 openfilm media-fingerprint 登记指纹（进 Studio 素材库，链接不复制语义一致）
4. 写/更新 handoff.json item
5. 若指定上轨：构造 clip 描述 → 调 Studio ops 写入 film.html
   - image: <img src="…#t=0,<duration||4>">
   - video/audio: 原样 src；at 缺省顺排
   - text+caption: 追加 WebVTT cue（若配音来自 Canvas audio 且带词时间戳，见 5.4）
6. 输出结果摘要（人看）/ JSON（agent 看，--json）
```

失败语义：2 失败（网络/URL 过期）→ 报「请在画布重新生成或改用上传」；5 失败 → 素材已入库，handoff 标记 `clipId: null`，可单独重试上轨，不重复下载。

### 5.4 配音与字幕联动（利用双方已有能力）

Canvas audio 节点若产出了配音（TTS/生成人声）：
1. 交接为 `<audio>` 片段；
2. 插件可选触发 OpenFilm **本地 Whisper ASR**（`src/local-asr.mjs`，逐词定时、中日文按字摊时）生成同名 `.vtt`；
3. 按 SPEC Words 约定落 `assets/flow/xxx.vtt`，Studio 字幕轨直接可用——**零新增 ASR 成本**，且全程本机不上云。

反向：OpenFilm 里人工切好的字幕（`NOTE Each cue is one subtitle…` 格式）可在回流时一并写入 Canvas 节点 metadata，供后续 text 节点引用。

### 5.5 密钥、iframe 与安全

| 问题 | 对策 |
| --- | --- |
| iframe 跨源 cookie（Studio 源 ≠ 插件子进程源） | 宿主模式弃 cookie，服务端直读本地加密 settings（§5.2.5）；执行路由的 `resolveGenerationConfig` 增加「本地文件」来源，优先级：请求显式 settings > 本地文件 > 环境变量 |
| 密钥进项目文件夹被 git 带走 | `.film/` 默认在 OpenFilm 项目的忽略规则内；插件启动时校验并自动补 `.gitignore` 条目；settings 加密后即使误提交也不泄露明文 |
| 密钥进 agent 上下文 | flow skill 明确「never read settings.json」；`flow` CLI 所有输出复用 Canvas 已有的 `safeProviderError` 脱敏；Studio 的 sealed-keys 测试模式扩展到插件目录 |
| 插件未授权即写文件 | 遵守插件协议：workbench/命令首次运行需用户在社区窗口授权；交接只写 `assets/` 与 `.film/flow/`，写 film.html 一律经 Studio ops（用户可见） |
| project-media 路径穿越 | 规范化后前缀校验 + realpath 校验，双保险；只读 |

### 5.6 智能体端到端编排

flow SKILL.md 教会 agent 的标准工作法（与 film/media skill 的分工不重叠）：

```
用户：「给我做一支 30 秒产品宣传片，赛博朋克风」
agent：
 1. (film skill) openfilm open 建项目
 2. (flow skill) 在画布建图：text(脚本) → text(分镜×N) → image(关键帧×N)
    → video(image-to-video×N) → audio(BGM/配音)
    逐节点 openfilm flow run --wait；上游产物自动注入下游（Canvas 已有能力）
 3. (flow skill) openfilm flow send --all-ready --order topo  → 素材顺排上轨
 4. (film skill) 写镜头页/标题页、调节奏、加字幕（ASR 联动）
 5. (film skill) openfilm look 自检 → 修 → openfilm render
 6. (flow skill) openfilm flow return 成片.mp4 → 画布出现成片节点，供用户指着说「第 12 秒重生成」
```

「指着说」跨系统引用：Studio 放映编辑器里点选某片段 → prompt-reference 已能表达 clip/时刻；flow skill 补充映射表——agent 经 handoff.json 反查 `clipId → nodeId`，即可把「这一刻画面重来」翻译成 Canvas 节点重跑 + 定点替换 `src`（保留 overrides 与剪辑参数）。

---

## 6. 关键时序

### 6.1 首次启用

```
用户在社区窗口添加 flow 插件并授权
→ Studio plugin-programs  spawn: node server.mjs (env: PORT, OPENFILM_PROJECT)
→ server.mjs 定位 app/ 内 Next 构建 → next start -p PORT（127.0.0.1）
→ 健康检查通过 → Studio workbench iframe 加载 http://127.0.0.1:PORT
→ Canvas 检测 OPENFILM_PROJECT → 宿主模式：打开 .film/flow/canvas.json（无则建空图）
→ 用户填 Providers（写加密 settings）→ 可用
```

### 6.2 素材交接（人点按钮）

```
Canvas「送上时间线」→ POST 插件 bridge /handoff {nodeId, index, placement}
→ materialize 下载 assets/flow/… → fingerprint 登记 → handoff.json upsert
→ Studio ops 写 film.html 新片段 → Studio watch 推送 → 剪辑编辑器时间线实时出现
→ Canvas 节点角标显示「已上轨 · clip#shot-03」
```

### 6.3 成片回流与迭代

```
openfilm render → out.mp4（项目内）
→ flow return：Canvas API 建 video 节点（project-media 代理 URL）
→ 用户：「第 12 秒那个镜头再生成一版」
→ agent：handoff 反查 nodeId → flow run --wait → flow send --index 新版
→ bridge 只更新该 clip 的 src（trim/at/overrides 原样保留）→ look 验证
```

---

## 7. 仓库与工程结构

### 7.1 代码放哪

**推荐：双仓库保持独立 + 插件目录内嵌构建产物。**

- Open Canvas 仓库新增 `plugin/` 构建目标：`npm run build:plugin` 产出 Next standalone 构建 + §5.1 的插件壳，打包为一个文件夹（符合「插件就是一个普通文件夹」的社区分发标准）；
- OpenFilm 仓库 `plugins/flow/` 存放该文件夹的发布版（或经 `openfilm skill add <github地址>` 从 Open Canvas 仓库直接安装——CLI 已支持仓库子目录拉取）；
- 桥接契约（§4）以 Open Canvas 仓库为源，OpenFilm 侧 vendor 一份 `.d.mts` + 契约测试，版本写入 handoff `version` 字段。

不合并 monorepo 的理由：两项目发布节奏/许可主体独立；OpenFilm 插件协议本就为「别人做的文件夹」设计；Open Canvas 的 Cloudflare 部署目标（OpenNext）与 OpenFilm 的 Node/Electron 目标互不拖累。

### 7.2 版本兼容矩阵（已核对）

| 依赖 | OpenFilm | Open Canvas | 结论 |
| --- | --- | --- | --- |
| Node | ≥22.18 | Next 15.5 要求 ≥18.18 | ✅ 统一 22 |
| React | 19.3 | 19.2 | ✅ 同主版本，iframe 隔离无共享 runtime |
| @xyflow/react | 12.12 | 12.10 | ✅ 各自独立，无冲突 |
| zod | 4（override ≥4.6.6） | 4.1 | ✅ 契约 schema 用交集语法 |
| Tailwind | 4 | 4 | ✅ iframe 隔离，样式互不污染 |
| 运行时 | 纯 Node .mjs | Next（需 Node server） | ✅ scripts.start 形态原生支持 |

### 7.3 OpenFilm 主仓需要的少量配合改动

| 位置 | 改动 | 说明 |
| --- | --- | --- |
| `studio/server/plugin-programs.mjs` | 无/极小 | 子进程生命周期已具备；确认健康检查与重启策略覆盖 Next 冷启动（~2–5s） |
| `studio/server/ops.mjs` | 确认外部调用面 | 若 ops 仅供 UI 内部调用，为 bridge 暴露一个受鉴权的本地 HTTP 端点（复用既有 http.mjs 鉴权），语义 = 编辑器「插入片段」 |
| `src/media-fingerprint.mjs` | 无 | 直接复用 |
| `plugins/README.md` | 文档 | 增补 flow 作为 material 类插件示例 |

---

## 8. 分阶段实施计划

### P0 — 文件级打通（约 1 周，先行验证价值）

不启动子进程、不做 UI 集成，只做 CLI 交接：

1. Open Canvas：`lib/materialize.ts` + 导出「节点产物清单 JSON」的 API（`GET /api/canvas/[id]/outputs`）；
2. 插件壳最小版：`bin/flow.mjs` 的 `list / send / send --all-ready`（Canvas 独立跑在 3000，插件按约定端口访问）；
3. handoff.json v1 + 契约测试；
4. Studio ops 插入片段端点（若无现成外部面）。

**验收**：独立开着 Open Canvas 生成 2 图 1 视频 1 音乐，终端跑 `openfilm flow send --all-ready --order topo`，Studio 时间线出现 4 个片段，`openfilm render` 出片；关掉 Canvas，片子照常播放渲染。

### P1 — workbench 一体化（约 2–3 周）

1. `scripts.start` 子进程 + 宿主模式（数据目录迁移、单画布、导航裁剪）；
2. 密钥加密存储 + 执行路由 settings 来源改造；
3. 「Send to Film」按钮 + 节点「已上轨」角标；
4. `flow return` 回流 + project-media 只读路由；
5. SKILL.md + `flow run --wait` + agent 端到端演示脚本；
6. ASR 字幕联动（可选开关）。

**验收**：桌面版社区窗口安装插件 → 授权 → 画布在 Studio 内可用；对 agent 说「做一支 20 秒发布视频」走通 §5.6 全流程；密钥不出现在项目明文/日志/agent 上下文。

### P2 — 深度协作（约 3–4 周）

1. Canvas 新增 `film` 节点类型：引用项目 film.html，卡片显示时长/轨道缩略图（复用 Studio 接触表），双击跳 Studio 剪辑编辑器；
2. 「指着说」跨系统反查（clipId ↔ nodeId）与定点重生成替换；
3. 批量重生成策略：节点新版产物 → diff 提示 → 人确认后替换 src（保留剪辑参数）；
4. 画布模板随社区分发（「产品宣传片」「口播短视频」图模板 + flow skill 配方）；
5. 交接的自动建议：拓扑序 + 音频对齐（beats/onsets 预计算文件，SPEC 已定义为数据而非 API）。

### P3 —（远期，可选）

- 按 Open Canvas 路线图抽 `packages/canvas-core`，届时评估把图执行器下沉为 OpenFilm 共享包、UI 改写为 `browser` custom element 形态（方案 B 的渐进版）；
- 多画布/多项目、执行队列、模型 catalog 双方共建。

---

## 9. 测试计划

对齐双方现有测试风格（OpenFilm：`node --test` 同目录 `.test.mjs`；Open Canvas：`tsx --test tests/*.test.ts`）：

| 层 | 用例 |
| --- | --- |
| 契约 | handoff.json schema 双向解析；版本不匹配拒绝；fingerprint 幂等 |
| 交接 | URL 过期报错语义；重复 send 不重复建片段；image 无 duration 补默认；text→caption 追加 VTT 不破坏手工 cue（NOTE 头） |
| 安全 | project-media 路径穿越（`..`、绝对路径、symlink）全拒绝；settings 加密落盘、错误脱敏（复用 safeProviderError 断言）；.gitignore 自动补齐 |
| 集成 | 子进程冷启动/崩溃重启后 handoff 可重入；插件关闭后 film 播放渲染不依赖插件（OpenFilm 既有不变量测试模式） |
| 回归 | OpenFilm `pnpm -r test` 与 Open Canvas `npm test` 全绿；overrides 保留断言：替换 src 后 overrides JSON 逐字节不变 |

浏览器内 UI 实测（iframe 加载、按钮流转、桌面端安装）列为**用户自行验收项**，不作为自动化门禁。

---

## 10. 风险与开放问题

| # | 风险 | 影响 | 缓解 |
| --- | --- | --- | --- |
| 1 | Next 子进程内存占用（~150–300MB）叠加 Studio + Electron + 渲染浏览器 | 低配机器压力 | 插件懒启动（首次打开 workbench/首个 flow 命令才拉起）；空闲超时退出（handoff/CLI 可再拉起）；P2 评估 standalone 精简 |
| 2 | Cyberbara/Replicate 产物 URL 短时效 | 交接失败 | 生成成功后**立即**后台预实体化（Canvas runner success 钩子），send 时大概率已本地化 |
| 3 | Studio ops 外部写入面不存在或语义不符 | P0 阻塞 | 备选：bridge 以「编辑器写文件」身份直接走 film-doc 严格解析 + 原子写（OpenFilm 已有 atomic.mjs），但需自证不破坏 SPEC 约束，测试加倍 |
| 4 | 双 React 应用 iframe 通信体验（主题/字体/快捷键不一致） | 体验割裂 | P1 统一设计令牌（双方都是 Tailwind 4，映射 CSS 变量即可）；postMessage 协议仅传引用不传状态 |
| 5 | Open Canvas alpha 期 API 变动 | 契约漂移 | handoff version 字段 + 契约测试双端跑；插件声明兼容的 Canvas 版本区间 |
| 6 | 上游注入规则（scene 推断）与 OpenFilm 语义冲突（如 Canvas 把 video 当 image_input） | 生成结果不符预期 | 不改 Canvas 规则；flow skill 写明各 scene 的输入约定，agent 建图时遵守 |
| 7 | 云依赖边界：Canvas 的 Cyberbara text 走非公开 Gemini endpoint | 自托管完整性 | 与 OpenFilm review 中「云耦合」同类问题；文档明示，推荐 OpenRouter/openai-compatible 路径 |

**开放问题（实施前需拍板）**：
1. 插件分发名与归属：`flow` 放 OpenFilm 官方 plugins 目录，还是 Open Canvas 仓库自维护、经社区提交？（建议后者，保持「官方编辑器即插件、社区插件同权」的对等叙事）
2. P0 阶段 Canvas 端口约定：固定 3000 还是读 `.film/flow/settings.json` 的 `port`？（建议后者，避免与用户其他 Next 项目冲突）
3. 回流成片是否需要同时写 handoff（目前设计不写，回流是 Film→Canvas 方向，handoff 只管 Canvas→Film）——保持单向，避免双向同步环。

---

## 附：本设计遵守的双方铁律清单

- [x] 影片永不依赖插件（素材实体化 + 标准 HTML/CSS）
- [x] 人的 overrides 永不被覆盖（交接只动 src/新增片段）
- [x] film.html 只经 host 正规通道写入，严格解析约束不旁路
- [x] 编辑器状态住自己的文件夹（.film/flow/），不进 film.html
- [x] BYOK 密钥只留本地，不进项目明文、日志、agent 上下文
- [x] local-first：无登录、无 credits、无云数据库依赖（Canvas 侧）；离线可剪辑渲染（Film 侧）
- [x] 插件运行需用户授权；未授权不写项目文件
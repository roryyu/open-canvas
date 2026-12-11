# Open Canvas

[中文](#中文说明) | [English](#english)

<img width="2586" height="1290" alt="image" src="https://github.com/user-attachments/assets/aa3b0b86-18ea-436e-8541-224571f2f680" />
<img width="2340" height="1398" alt="image" src="https://github.com/user-attachments/assets/96697e17-55cc-444b-8cba-708bd2c9a633" />

## 中文说明

`Open Canvas` 是一个 local-first 的工作流画布项目，从 Cyberbara 内部 canvas 的产品方向中抽离出来。

状态：`alpha`

目标很直接：

- 保持画布本身开源、容易 fork
- 允许用户自带 API Key
- 让整套工作流可以在本地机器上直接运行，不依赖 Cyberbara 登录、credits 或数据库初始化

## 这个 alpha 版本目前已经支持

- 画布列表页和 studio 页面，studio 现在运行的是从主应用抽离出来的真实 `CanvasStudioShell`
- 共享 canvas 图模型中的 note、text、image、video、audio 和 film（影片）节点类型
- 通过本地 BYOK 设置表单支持 `Cyberbara`、`OpenRouter` 和 `Replicate`
- 基于磁盘 JSON 文件的多画布本地持久化
- JSON 导出和导入（中文标题保留原样作为文件名）
- 自动把上游节点输出注入下游执行
- 支持通过 Cyberbara 或自定义存储上传 image/video 节点资源；audio 节点通过 S3 兼容存储上传
- 本地模板：把画布发布成模板、生成分享链接、从链接复制成新画布
- 影片节点：把上游素材剪成成片（见「影片剪辑」）

## Provider 模型

这个 starter 有意保持 provider 层足够简单。

- `Text` 节点可以调用 `Cyberbara` 或 `OpenRouter`
- `Image` 和 `Video` 节点可以调用 `Cyberbara` 或 `Replicate`
- 上传可以使用 `Cyberbara` 存储或 `S3-compatible` 存储

`Cyberbara` 是新建 text、image 和 video 节点时的默认 provider。媒体生成和上传走公开文档里的 `cyberbara.com/api/v1` API。文本节点使用的是 Cyberbara 主 canvas 栈当前使用的 Gemini 3 Flash chat endpoint。

如果某个 Cyberbara key 只具备媒体权限，调用 Gemini endpoint 时被拒绝，请在节点编辑器里把 text 节点切到 `OpenRouter`。

如果你使用 Cyberbara 做媒体生成，一把 API key 就足够覆盖图片生成、视频生成和上传。

## 存储抽象

这个仓库包含一个存储 provider 接口，以及两条上传路径：

- `Cyberbara` 上传，复用同一个 Cyberbara API key
- `S3-compatible` 上传，用于自托管或第三方对象存储

- 存储协议定义在 `lib/storage/index.ts`
- provider 初始化在 `lib/storage/manager.ts`
- 第一个适配器是 `lib/storage/s3-compatible.ts`
- 上传请求解析和校验在 `lib/uploads.ts`
- 上传路由在 `app/api/uploads/images/route.ts` 和 `app/api/uploads/videos/route.ts`

### 支持的配置

你可以在应用内的 provider 设置表单里保存存储配置，也可以用环境变量设置服务端默认值：

```bash
STORAGE_PROVIDER=s3-compatible
STORAGE_S3_ENDPOINT=https://your-s3-endpoint.example.com
STORAGE_S3_REGION=auto
STORAGE_S3_ACCESS_KEY_ID=...
STORAGE_S3_SECRET_ACCESS_KEY=...
STORAGE_S3_BUCKET=open-canvas
STORAGE_S3_PUBLIC_DOMAIN=https://cdn.example.com
STORAGE_S3_PATH_PREFIX=uploads
```

这套配置适用于任意 S3-compatible 后端，包括自托管对象存储。

## 本地持久化

这个应用是 local-first，但当前持久化模型已经更接近主产品 shell。

- 画布和运行记录存储在 `data/open-canvas-db.json`
- provider 设置通过应用内 `Providers` 表单保存，并同步到一个本地 cookie 供服务端路由读取
- 根路由 `/` 和 `/canvas` 都会打开本地画布列表页
- 每次导入 JSON 文件都会创建一个全新的本地画布，而不是覆盖已有画布

你可以在列表页或 studio 内的 `Canvases` 对话框中创建、重命名、删除和打开多个画布。导出功能在 studio 页面里。导入功能在列表页和 studio 页面里都可用。

## 业务流程

一次完整的创作链路：

```
列表页 新建/导入画布
  → studio 加节点（note / text / image / video / audio / film）
  → 连线：上游输出自动成为下游输入
  → 生成类节点： Providers 里的 Key → execute → 轮询 run → 产物回填节点
  → 上传类节点： image/video 走 Cyberbara 或 S3；audio 走 S3
  → film 节点：素材铺轨 → 内嵌 OpenFilm Studio 剪辑 → 渲染成片 → 成片可继续接下游 video 节点
  → 自动保存（revision 乐观锁，冲突自动 rebase）
  → 导出 JSON / 发布为本地模板 → 分享链接 → 复制成新画布
```

关键约定：

- **执行同构**：所有节点都是 `execute` 起跑 + `runs/{id}` 轮询；生成类走提供方，影片类走本地引擎，前端不区分。
- **版本一致**：图谱保存带 `revision`；服务端写过的变更（节点产物、影片项目引用）连同新 revision 一起回填，避免多余冲突。
- **节点实例归属**：影片项目目录按「画布 + 节点」归属；复制/粘贴节点、发布模板都会清掉项目引用，副本重新建项目，不会两个节点写同一份剪辑。
- **模板快照**：发布时去掉运行态（status / runId / 导出作业），保留素材与产物；同一画布重复发布沿用原分享键。

## 影片剪辑（OpenFilm 引擎）

画布新增 `film`（影片）节点：把上游的图片、视频、音频节点剪成一段成片。生成类节点照旧走 BYOK 提供方，影片节点走本机的 OpenFilm Studio，两条链路互不影响。

### 分层

```
shared/lib/film/            契约与纯函数（前后端共用，可单测）
  types.ts                  DTO：项目引用、时间线、导出作业
  timeline.ts               film.html 读侧映射 + 素材铺轨 ops
  material.ts               媒体地址 → 项目内相对路径
shared/lib/canvas/
  film-execution.ts         影片节点描述符：按画布位置收上游素材
shared/services/canvas/
  local-film-runner.ts      执行链路：execute 起跑 + query 轮询（与生成节点同构）
lib/film/                   引擎适配层（Node-only，唯一认识 Studio 协议的地方）
  config.ts                 引擎位置、端口、工作区
  engine.ts                 进程生命周期 + 带密钥的 HTTP 客户端
  projects.ts               项目目录、素材导入、film.html 读写
  exports.ts                导出作业
app/api/film/               session / timeline / media 三个路由
shared/blocks/film/         节点面板 + 内嵌剪辑器
```

约束：`lib/film` 之外不出现 Studio 的路由与字段；前端只消费 `shared/lib/film` 的 DTO；open-canvas 不 import openfilm 的代码，引擎始终是独立进程。

### 引擎前提

```bash
cd ../openfilm/packages/openfilm
npm install        # 安装依赖并自动构建 Studio 界面（studio/ui/dist）
```

还需要本机 `ffmpeg` / `ffprobe`，以及 Playwright 的 Chromium（`npx playwright install chromium`）。首次打开剪辑器时引擎会自动后台启动，一台机器一个实例。

可选环境变量见 `.env.example`：`OPENFILM_SOURCE`、`OPENFILM_HOME`、`OPENFILM_STUDIO_PORT`、`FILM_WORKSPACE_ROOT`，全部留空即用默认值。

### 数据落点

- 一个影片节点一个项目目录：`data/films/<canvasId>/<nodeId>/`，内含 `film.html`、`assets/`、`renders/`
- 素材按节点 id 落盘（`assets/<nodeId>.<ext>`），重复导入覆盖同名文件，时间线引用不变
- 铺轨是幂等的：已存在的片段不重复插入，用户在剪辑器里剪好的时间线不会被覆盖
- 成片写进项目的 `renders/`，画布通过 `/api/film/media` 取流播放（支持 Range）
- 编辑器地址带启动密钥，只在会话应答里出现，不写进画布图谱

### 边界

影片引擎依赖本机进程、文件系统、Chromium 与 ffmpeg，因此 `film` 节点只在 Node 运行时可用；Cloudflare 部署（`cf:deploy`）下打开剪辑器会明确报引擎不可用，其余节点不受影响。

## 本地运行

```bash
pnpm install
pnpm dev
```

打开 `http://localhost:3000`。

首屏是画布列表页。你可以从这里新建画布，或者导入已有的 JSON 导出文件。

进入某个画布后，打开 `Providers` 按钮，按需保存以下配置：

- `Cyberbara API Key`：用于 Cyberbara 的文本、图片、视频和上传流程
- `OpenRouter API Key`：如果你想让 text 节点改走 OpenRouter
- `Replicate API Token`：如果你想让 image 或 video 节点改走 Replicate
- 可选的 `S3-compatible` 存储配置：如果你想把上传资源写入自己的对象存储

表单在保存前会校验 provider 配置：

- 非法 URL 会被拒绝
- 启用 Cyberbara 上传时，`Cyberbara API Key` 必填
- 启用 S3 存储时，endpoint、access key、secret key 和 bucket 必填
- 保存后的值还会写入本地 cookie，供服务端执行路由读取

如果你不启用存储，上传按钮会保持不可用，因为没有任何存储 provider 能接收文件。

## 模型预期

这个仓库目前还没有内置 provider model catalog。每个节点的 model 字符串需要你自己填写。

示例：

- text 节点：任意兼容 OpenRouter 的 chat model
- image 节点：Cyberbara 的 model slug，例如 `nano-banana-pro`，或者 Replicate 的 model slug
- video 节点：Cyberbara 的 model slug，例如 `seedance-1-lite`，或者 Replicate 的 model slug

对于 Replicate 节点，advanced JSON 输入框里的内容会合并进请求 `input`。

对于 Cyberbara 的 image/video 节点，advanced JSON 输入框里的内容会成为请求里的 `options` 对象。应用还会自动推断 `scene`：

- `text-to-image` / `image-to-image`
- `text-to-video` / `image-to-video` / `video-to-video`

Canvas 会套用以下规则：

- 如果 `input.prompt` 缺失，会自动用节点 prompt 补上
- 如果存在上游媒体节点，并且你没有手动设置图片字段，它会把该媒体 URL 注入一个通用图片输入字段
- 如果某个 Cyberbara 媒体节点存在上游媒体，并且你没有手动设置 `image_input` 或 `video_input`，它会自动注入这些值

## 当前版本的已知限制

- 没有 auth 或多用户同步
- 没有带鉴权或多租户的托管存储工作流
- 模板与分享链接只在本机有效（存在本地 JSON 里）；跨机器分享请用 JSON 导出/导入
- 没有公开的模板库（只能逐个分享链接）
- audio 节点只支持上传：本地壳没有音频生成提供方，生成入口已置灰并说明原因
- 没有执行队列
- 还没有基于模型 schema 动态生成 provider 表单
- 还没有 model catalog
- Cyberbara text 目前仍依赖主产品栈使用的 Gemini 3 Flash endpoint，而不是公开媒体 API
- `/api/media/proxy` 不限制目标 host（为了播放任意 BYOK 远端媒体）；公网部署时请自行加白名单或反代限制
- 旧壳遗留代码未被任何路由使用：`components/canvas-app.tsx`、`/api/execute`、`/api/uploads/*`（保留作参考，不影响当前流程）

## 拆分路线图

### Phase 1

- local-first 独立应用
- BYOK provider 执行
- JSON 导入导出

### Phase 2

- 把 Cyberbara 当前纯画布图逻辑抽成共享 package
- 将节点 schema 和执行描述符移动到 `packages/canvas-core`
- 将 provider adapters 拆成独立 package

### Phase 3

- 社区维护的模型注册表
- provider 专属设置面板
- 可插拔持久化层，例如 IndexedDB、SQLite、Supabase 或文件模式

## 为什么这样设计

生产环境里的 Cyberbara canvas 强依赖 auth、云端持久化、审核、credit 计费和任务编排。

这个仓库采取了另一种取向：

- 在可行范围内保留真实的 studio shell 体验
- 用本地 JSON 存储替代托管持久化
- 保持 provider adapter 可替换
- 默认让用户的密钥只留在本地

## 发布前

在发布这个仓库之前，请先阅读 [RELEASING.md](./RELEASING.md)。

简版清单：

- 确认你有权发布这个仓库里的每一个文件
- 选好公开仓库名称和描述
- 在 README 中补全 provider 示例
- 使用你自己的 OpenRouter、Cyberbara、Replicate 和存储凭据完整跑一遍流程

贡献指南见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## English

`Open Canvas` is a local-first workflow canvas extracted from the direction of Cyberbara's internal canvas.

Status: `alpha`

The goal is straightforward:

- keep the canvas itself open and easy to fork
- let users bring their own API keys
- make the workflow runnable on a local machine without Cyberbara auth, credits, or database setup

## What this alpha already does

- a canvas list page plus a studio page that now runs the real `CanvasStudioShell` extracted from the main app
- note, text, image, video, audio, and film node types in the shared canvas graph model
- `Cyberbara`, `OpenRouter`, and `Replicate` provider support through a local BYOK settings form
- multiple local canvases backed by a JSON file on disk
- export and import as JSON (non-ASCII titles are kept in the file name)
- upstream node output injected into downstream execution
- Cyberbara or storage-backed image and video uploads; audio uploads through S3-compatible storage
- local templates: publish a canvas as a template, get a share link, copy it into a new canvas
- film nodes: cut upstream material into a finished video (see "Film editing")

## Provider model

This starter keeps the provider layer intentionally simple.

- `Text` nodes can call `Cyberbara` or `OpenRouter`
- `Image` and `Video` nodes can call `Cyberbara` or `Replicate`
- uploads can use `Cyberbara` storage or `S3-compatible` storage

`Cyberbara` is the default provider for new text, image, and video nodes. Media generation and uploads use the documented `cyberbara.com/api/v1` API. Text uses the Gemini 3 Flash chat endpoint used by the main Cyberbara canvas stack.

If a specific Cyberbara key is scoped for media only and is rejected by the Gemini endpoint, switch text nodes to `OpenRouter` in the node editor.

If you choose Cyberbara for media work, one API key is enough for image generation, video generation, and uploads.

## Storage abstraction

This repo includes a storage provider interface and two upload paths:

- `Cyberbara` uploads, which reuse the same Cyberbara API key
- `S3-compatible` uploads for self-hosted or third-party object storage

- storage contracts live in `lib/storage/index.ts`
- provider bootstrapping lives in `lib/storage/manager.ts`
- the first adapter is `lib/storage/s3-compatible.ts`
- upload request parsing and validation live in `lib/uploads.ts`
- upload routes live in `app/api/uploads/images/route.ts` and `app/api/uploads/videos/route.ts`

### Supported configuration

You can save storage values in the in-app provider settings form, or set server-side defaults as environment variables:

```bash
STORAGE_PROVIDER=s3-compatible
STORAGE_S3_ENDPOINT=https://your-s3-endpoint.example.com
STORAGE_S3_REGION=auto
STORAGE_S3_ACCESS_KEY_ID=...
STORAGE_S3_SECRET_ACCESS_KEY=...
STORAGE_S3_BUCKET=open-canvas
STORAGE_S3_PUBLIC_DOMAIN=https://cdn.example.com
STORAGE_S3_PATH_PREFIX=uploads
```

This is designed to work with any S3-compatible backend, including self-hosted object storage.

## Local persistence

The app is local-first, but the persistence model is now closer to the main product shell.

- canvases and run records are stored in `data/open-canvas-db.json`
- provider settings are saved through the in-app `Providers` form and mirrored into a local cookie for server routes
- the root route `/` and `/canvas` both open the local canvas list page
- each imported JSON file creates a brand new local canvas instead of overwriting an existing one

You can create, rename, delete, and open multiple canvases from the list page or the in-studio `Canvases` dialog. Export is available from the studio page. Import is available from both the list page and the studio page.

## Business flow

One complete creation path:

```
list page: create / import a canvas
  → studio: add nodes (note / text / image / video / audio / film)
  → connect: upstream output becomes downstream input
  → generation nodes: key from Providers → execute → poll run → output lands on the node
  → upload nodes: image/video via Cyberbara or S3; audio via S3
  → film node: lay material → edit in embedded OpenFilm Studio → render → the result can feed downstream video nodes
  → autosave (optimistic revision lock, conflicts rebased automatically)
  → export JSON / publish as a local template → share link → copy into a new canvas
```

Key invariants:

- **Uniform execution**: every node is `execute` + polling `runs/{id}`; generation goes to providers, film goes to the local engine, and the client does not branch.
- **Revision consistency**: graph saves carry `revision`; server-side writes (node output, film project reference) are applied together with the new revision so no spurious conflict appears.
- **Node instance ownership**: a film project folder belongs to "canvas + node". Duplicating/pasting a node or publishing a template clears the project reference, so a copy builds its own project instead of two nodes writing one edit.
- **Template snapshot**: publishing strips runtime state (status / runId / export job) and keeps material and outputs; republishing the same canvas keeps the original share key.

## Film editing (the OpenFilm engine)

The canvas gains a `film` node: it cuts upstream image, video and audio nodes into a finished video. Generation nodes keep using BYOK providers; film nodes use a local OpenFilm Studio. The two paths do not interfere.

### Layers

```
shared/lib/film/            contracts and pure functions (shared, unit-testable)
shared/lib/canvas/film-execution.ts   film descriptor: collects upstream material
shared/services/canvas/local-film-runner.ts  execute + poll, same shape as generation
lib/film/                   engine adapter (Node-only, the only place that knows Studio's API)
app/api/film/               session / timeline / media routes
shared/blocks/film/         node panel + embedded editor
```

Rules: Studio routes and fields never appear outside `lib/film`; the client only consumes `shared/lib/film` DTOs; open-canvas never imports openfilm code — the engine is always a separate process.

### Engine prerequisites

```bash
cd ../openfilm/packages/openfilm
npm install        # installs deps and builds the Studio UI (studio/ui/dist)
```

Also needed: local `ffmpeg` / `ffprobe` and Playwright's Chromium (`npx playwright install chromium`). The engine starts itself in the background the first time the editor opens; one instance per machine.

Optional variables are listed in `.env.example`: `OPENFILM_SOURCE`, `OPENFILM_HOME`, `OPENFILM_STUDIO_PORT`, `FILM_WORKSPACE_ROOT`. Leaving them empty uses the defaults.

### Where things live

- one project folder per film node: `data/films/<canvasId>/<nodeId>/` with `film.html`, `assets/`, `renders/`
- material lands as `assets/<nodeId>.<ext>`; re-import overwrites the same file so timeline references stay valid
- laying material is idempotent: existing clips are never duplicated, and a timeline edited in Studio is not overwritten
- the finished video is written to the project's `renders/` and played through `/api/film/media` (Range supported)
- the editor URL carries the launch key; it is returned per session and never stored in the canvas graph

### Boundary

The engine needs local processes, a filesystem, Chromium and ffmpeg, so `film` nodes only work under the Node runtime. On a Cloudflare deploy (`cf:deploy`) opening the editor reports the engine as unavailable; every other node is unaffected.

## Run locally

```bash
pnpm install
pnpm dev
```

Open `http://localhost:3000`.

The first screen is the canvas list page. From there you can create a canvas or import an existing JSON export.

Inside a canvas, open the `Providers` button and save what you need:

- `Cyberbara API Key` for Cyberbara text, image, video, and upload flows
- `OpenRouter API Key` if you want text nodes to run on OpenRouter instead
- `Replicate API Token` if you want to run image or video nodes on Replicate instead
- optional `S3-compatible` storage settings if you want uploads to go to your own object storage

The form validates provider values before saving:

- invalid URLs are rejected
- `Cyberbara API Key` is required when Cyberbara uploads are enabled
- S3 endpoint, access key, secret key, and bucket are required when storage is enabled
- saved values are also written to a local cookie so the server-side execution routes can read them

If you leave storage disabled, upload buttons stay unavailable because no storage provider can accept the file.

## Model expectations

This repo does not hardcode provider catalogs yet. You supply the model string on each node.

Examples:

- text node: an OpenRouter-compatible chat model
- image node: a Cyberbara model slug such as `nano-banana-pro`, or a Replicate model slug
- video node: a Cyberbara model slug such as `seedance-1-lite`, or a Replicate model slug

For Replicate nodes, the advanced JSON box is merged into the request `input`.

For Cyberbara image and video nodes, the advanced JSON box becomes the request `options` object. The app also infers the `scene` automatically:

- `text-to-image` / `image-to-image`
- `text-to-video` / `image-to-video` / `video-to-video`

The canvas applies these rules:

- if `input.prompt` is missing, it fills it from the node prompt
- if an upstream media node exists and you did not set your own image field, it injects that media URL into a common image input field
- if a Cyberbara media node has upstream media and you did not set your own `image_input` or `video_input`, it injects those values automatically

## Known limitations in this first cut

- no auth or multi-user sync
- no auth-gated or multi-tenant hosted storage workflow
- templates and share links are local to this machine (stored in the local JSON); use JSON export/import to share across machines
- no public template gallery (links are shared one by one)
- audio nodes are upload-only: this local shell has no audio generation provider, so the generate entry is disabled with a reason
- no execution queue
- no provider-specific dynamic form generation from model schemas yet
- no model catalog yet
- Cyberbara text currently depends on the Gemini 3 Flash endpoint that the main product stack uses, not the documented public media API surface
- `/api/media/proxy` does not restrict the target host (so any BYOK remote media can play); add an allowlist or a reverse-proxy restriction before exposing it publicly
- legacy shell code is not used by any route: `components/canvas-app.tsx`, `/api/execute`, `/api/uploads/*` (kept for reference, not part of the current flow)

## Extraction roadmap

### Phase 1

- local-first standalone app
- BYOK provider execution
- JSON import and export

### Phase 2

- extract current pure canvas graph logic from Cyberbara into a shared package
- move node schemas and execution descriptors into `packages/canvas-core`
- add provider adapters as separate packages

### Phase 3

- community-maintained model registry
- provider-specific settings panels
- pluggable persistence layers such as IndexedDB, SQLite, Supabase, or file-backed local mode

## Why this shape

The production Cyberbara canvas is tightly coupled to auth, cloud persistence, moderation, credit accounting, and task orchestration.

This repo takes a different stance:

- keep the real studio shell experience where possible
- replace hosted persistence with a local JSON store
- keep provider adapters replaceable
- keep user secrets local by default

## Publishing

Before you publish this repo, read [RELEASING.md](./RELEASING.md).

The short version:

- confirm you have the right to publish every file in this repo
- choose your public repo name and description
- fill provider examples in the README
- test a full flow with your own OpenRouter, Cyberbara, Replicate, and storage credentials

Contribution guidelines live in [CONTRIBUTING.md](./CONTRIBUTING.md).

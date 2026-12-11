import { createHash } from 'node:crypto';

import {
  createCyberbaraGeneration,
  queryCyberbaraTask,
  runCyberbaraText,
} from '@/lib/cyberbara';
import { runOpenAIImages } from '@/lib/openai-images';
import { runOpenAICompatibleText } from '@/lib/openrouter';
import {
  isNativeVideoProvider,
  normalizeProviderBaseUrl,
  parseProviderInput,
  resolveGenerationConfig,
} from '@/lib/provider-settings';
import {
  createReplicatePrediction,
  queryReplicatePrediction,
} from '@/lib/replicate';
import type {
  GenerationKind,
  GenerationProviderConfig,
  ProviderSettings,
} from '@/lib/types';
import type {
  CanvasMediaTaskDescriptor,
  CanvasTextTaskDescriptor,
} from '@/shared/lib/canvas/execution';
import type { CanvasNodeRunRecord } from '@/shared/lib/canvas/types';

export interface MediaGenerationResult {
  status: 'running' | 'success' | 'error';
  predictionId: string | null;
  outputMediaUrl: string;
  errorMessage?: string;
}

export function providerKeyFingerprint(apiKey: string) {
  return createHash('sha256').update(apiKey.trim()).digest('hex');
}

export function validateGenerationConfig(config: GenerationProviderConfig) {
  if (!config.apiKey.trim())
    throw new Error(`${config.provider} API Key 未配置，请打开提供方设置。`);
  parseProviderInput(config.inputJson);
}

export function runProviderText(
  config: GenerationProviderConfig,
  task: CanvasTextTaskDescriptor
) {
  const input = {
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    model: task.model,
    prompt: task.userMessage,
    contextText: [],
    imageUrls: task.inputs.imageInputs.map((item) => item.url),
  };
  if (config.provider === 'cyberbara') return runCyberbaraText(input);
  if (
    config.provider === 'openai-compatible' ||
    config.provider === 'openrouter'
  ) {
    return runOpenAICompatibleText({
      ...input,
      options: parseProviderInput(config.inputJson),
      providerLabel:
        config.provider === 'openrouter' ? 'OpenRouter' : 'OpenAI compatible',
    });
  }
  throw new Error(`${config.provider} 不支持语言生成。`);
}

function mapReplicateResult(
  result: Awaited<ReturnType<typeof queryReplicatePrediction>>
): MediaGenerationResult {
  return {
    ...result,
    status:
      result.status === 'succeeded'
        ? 'success'
        : result.status === 'failed' || result.status === 'canceled'
          ? 'error'
          : 'running',
  };
}

function hasMediaPlaceholder(value: unknown, token: string): boolean {
  if (typeof value === 'string') return value === token;
  if (Array.isArray(value))
    return value.some((item) => hasMediaPlaceholder(item, token));
  if (value && typeof value === 'object') {
    return Object.values(value).some((item) =>
      hasMediaPlaceholder(item, token)
    );
  }
  return false;
}

function expandMediaInput(
  value: unknown,
  task: CanvasMediaTaskDescriptor
): unknown {
  const replacements: Record<string, unknown> = {
    $images: task.inputs.imageInputs.map((item) => item.url),
    $videos: task.inputs.videoInputs.map((item) => item.url),
    $audios: task.inputs.audioInputs.map((item) => item.url),
    $image: task.inputs.imageInputs[0]?.url || '',
    $video: task.inputs.videoInputs[0]?.url || '',
    $audio: task.inputs.audioInputs[0]?.url || '',
  };
  if (typeof value === 'string' && Object.hasOwn(replacements, value))
    return replacements[value];
  if (Array.isArray(value))
    return value.map((item) => expandMediaInput(item, task));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        expandMediaInput(item, task),
      ])
    );
  }
  return value;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function videoProviderError(payload: Record<string, unknown>) {
  const error = payload.error;
  const message = typeof error === 'string' ? error : asRecord(error).message;
  return typeof message === 'string' ? message : '';
}

async function videoProviderRequest(
  config: GenerationProviderConfig,
  path: string,
  body?: Record<string, unknown>
) {
  const response = await fetch(`${normalizeProviderBaseUrl(config.baseUrl)}${path}`, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(60_000),
    headers: {
      Authorization: `Bearer ${config.apiKey.trim()}`,
      'Content-Type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const raw: unknown = await response.json().catch(() => null);
  const payload = asRecord(raw);
  if (!response.ok) {
    throw new Error(videoProviderError(payload) || `${config.provider} 请求失败（HTTP ${response.status}）。`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${config.provider} 返回了无效的任务响应。`);
  }
  // 任务失败由状态映射落为终态；独立的 API 错误保留任务供重试。
  if (payload.error && !payload.status && !payload.task) {
    throw new Error(videoProviderError(payload) || `${config.provider} API 请求失败。`);
  }
  return payload;
}

function buildVideoContent(task: CanvasMediaTaskDescriptor, imageUrls: string[]) {
  const options = { ...task.options };
  const mode = options.reference_mode ?? 'auto';
  delete options.reference_mode;
  delete options.prompt;
  if (!['auto', 'first_frame', 'first_last_frames', 'omni_reference'].includes(String(mode))) {
    throw new Error('reference_mode 必须为 auto、first_frame、first_last_frames 或 omni_reference。');
  }
  const hasAv = task.inputs.videoInputs.length > 0 || task.inputs.audioInputs.length > 0;
  const firstFrame = mode === 'first_frame' || (mode === 'auto' && imageUrls.length === 1 && !hasAv);
  const firstLast = mode === 'first_last_frames';
  if ((firstFrame && imageUrls.length !== 1) || (firstLast && imageUrls.length !== 2) || ((firstFrame || firstLast) && hasAv)) {
    throw new Error('首帧模式需要恰好一张图，首尾帧模式需要恰好两张图；不能同时连接视频或音频，请使用 omni_reference。');
  }
  const content: Record<string, unknown>[] = [
    { type: 'text', text: task.prompt },
    ...imageUrls.map((url, index) => ({
      type: 'image_url',
      image_url: { url },
      role: firstLast ? (index === 0 ? 'first_frame' : 'last_frame') : firstFrame ? 'first_frame' : 'reference_image',
    })),
    ...task.inputs.videoInputs.map(({ url }) => ({ type: 'video_url', video_url: { url }, role: 'reference_video' })),
    ...task.inputs.audioInputs.map(({ url }) => ({ type: 'audio_url', audio_url: { url }, role: 'reference_audio' })),
  ];
  return { content, firstFrame, firstLast, options };
}

function buildNativeVideoBody(
  config: GenerationProviderConfig,
  task: CanvasMediaTaskDescriptor,
  imageUrls: string[]
) {
  const { content, firstFrame, firstLast, options } = buildVideoContent(task, imageUrls);
  const body: Record<string, unknown> = {
    duration: 5,
    resolution: config.provider === 'minimax' ? '768P' : '720p',
    ratio: '16:9',
    ...options,
    // 模型、提示词和所有连线媒体始终来自画布，不被额外参数替换。
    model: task.model,
    content,
  };
  if (firstFrame || firstLast) body.ratio = 'adaptive';
  if (config.provider === 'minimax') body.response_format = 'task';
  return body;
}

// 胜算云统一任务网关：POST /tasks/generations，content 结构与原生一致，外层参数按网关约定。
function buildUnifiedVideoBody(
  task: CanvasMediaTaskDescriptor,
  imageUrls: string[]
) {
  const { content, firstFrame, firstLast, options } = buildVideoContent(task, imageUrls);
  // 同一网关下可跑不同厂商模型，分辨率格式随模型而异，按模型前缀给默认值，可用 JSON 覆盖。
  const model = String(task.model);
  const resolution = model.startsWith('minimax') ? '768P' : '720p';
  // generate_audio 只有 Seedance/字节系端点接受；MiniMax 等端点收到会直接 400，
  // 所以不能按网关统一下发，需要时由模型参数 JSON 显式开启。
  const acceptsGenerateAudio = /seedance|bytedance|doubao/i.test(model);
  const body: Record<string, unknown> = {
    duration: 5,
    resolution,
    ratio: '16:9',
    ...(acceptsGenerateAudio ? { generate_audio: false } : {}),
    ...options,
    model: task.model,
    content,
  };
  if (firstFrame || firstLast) body.ratio = 'adaptive';
  return body;
}

// 胜算云图像：请求体用顶层 prompt 字符串（非 content 数组），size/negative_prompt 等参数透传。
function buildUnifiedImageBody(
  task: CanvasMediaTaskDescriptor
): Record<string, unknown> {
  const options = { ...task.options };
  delete options.prompt;
  delete options.model;
  return {
    model: task.model,
    prompt: task.prompt,
    n: 1,
    ...options,
  };
}

function mapNativeVideoResult(
  provider: GenerationProviderConfig['provider'],
  payload: Record<string, unknown>,
  taskId?: string
): MediaGenerationResult {
  // H3 V2 支持 task 包装及 flat 格式；Ark 使用顶层任务对象。
  const task = provider === 'minimax' && payload.task ? asRecord(payload.task) : payload;
  const id = task.id ?? task.task_id;
  if (taskId && id !== undefined && id !== taskId) {
    throw new Error(`${provider} 返回的任务 ID 与查询不一致。`);
  }
  const predictionId = typeof id === 'string' && id.trim() ? id : taskId || null;
  const rawStatus = typeof task.status === 'string' ? task.status.toLowerCase() : '';
  const running = ['queued', 'pending', 'running', 'processing'];
  const failed = ['failed', 'cancelled', 'canceled', 'expired'];
  if (!rawStatus && taskId) throw new Error(`${provider} 查询响应缺少任务状态。`);
  if (rawStatus && !running.includes(rawStatus) && !failed.includes(rawStatus) && rawStatus !== 'succeeded') {
    throw new Error(`${provider} 返回了未知任务状态：${rawStatus}`);
  }
  const status = rawStatus === 'succeeded' ? 'success' : failed.includes(rawStatus) ? 'error' : 'running';
  const content = asRecord(task.content);
  const url = provider === 'minimax' ? content.url : content.video_url;
  let outputMediaUrl = '';
  if (status === 'success' && typeof url === 'string') {
    try {
      const parsed = new URL(url);
      if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) outputMediaUrl = url;
    } catch { /* 非法产物地址由 assertMediaResult 判定为失败。 */ }
  }
  return {
    status,
    predictionId,
    outputMediaUrl,
    errorMessage: status === 'error' ? videoProviderError(task) || `${provider} 视频任务${rawStatus === 'expired' ? '已过期' : '失败或已取消'}。` : undefined,
  };
}

function unifiedMessage(payload: Record<string, unknown>) {
  return typeof payload.message === 'string' ? payload.message.trim() : '';
}

function unifiedFailReason(task: Record<string, unknown>) {
  return typeof task.fail_reason === 'string' ? task.fail_reason.trim() : '';
}

// 胜算云统一响应：{ code, message, data: { request_id, task_id, status, fail_reason, data: { video_urls } } }
function mapUnifiedVideoResult(
  payload: Record<string, unknown>,
  taskId?: string
): MediaGenerationResult {
  // code 非 success 属于 API 层错误，抛出以保留运行态供重试。
  if (typeof payload.code === 'string' && payload.code !== 'success') {
    throw new Error(unifiedMessage(payload) || 'shengsuanyun API 请求失败。');
  }
  const task = asRecord(payload.data);
  const id = task.request_id ?? task.task_id;
  if (taskId && id !== undefined && id !== taskId) {
    throw new Error('shengsuanyun 返回的任务 ID 与查询不一致。');
  }
  const predictionId = typeof id === 'string' && id.trim() ? id : taskId || null;
  const rawStatus = typeof task.status === 'string' ? task.status.toUpperCase() : '';
  const running = ['SUBMITTING', 'SUBMITTED', 'PENDING', 'QUEUED', 'RUNNING', 'PROCESSING', 'IN_PROGRESS'];
  const failed = ['FAILURE', 'FAILED', 'CANCELED', 'CANCELLED', 'EXPIRED'];
  const succeeded = ['COMPLETED', 'SUCCESS', 'SUCCEEDED'];
  if (!rawStatus && taskId) throw new Error('shengsuanyun 查询响应缺少任务状态。');
  if (rawStatus && !running.includes(rawStatus) && !failed.includes(rawStatus) && !succeeded.includes(rawStatus)) {
    throw new Error(`shengsuanyun 返回了未知任务状态：${rawStatus}`);
  }
  const status = succeeded.includes(rawStatus) ? 'success' : failed.includes(rawStatus) ? 'error' : 'running';
  const resultData = asRecord(task.data);
  // 视频产物在 video_urls，图像产物在 image_urls 或 url；按候选顺序取首个有效数组的首元素。
  const candidateLists = [resultData.video_urls, resultData.image_urls, resultData.url];
  let firstUrl: unknown;
  for (const list of candidateLists) {
    if (Array.isArray(list) && typeof list[0] === 'string') { firstUrl = list[0]; break; }
  }
  let outputMediaUrl = '';
  if (status === 'success' && typeof firstUrl === 'string') {
    try {
      const parsed = new URL(firstUrl);
      if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) outputMediaUrl = firstUrl;
    } catch { /* 非法产物地址由 assertMediaResult 判定为失败。 */ }
  }
  return {
    status,
    predictionId,
    outputMediaUrl,
    errorMessage: status === 'error'
      ? unifiedFailReason(task) || unifiedMessage(payload) || `shengsuanyun 视频任务${rawStatus === 'EXPIRED' ? '已过期' : '失败或已取消'}。`
      : undefined,
  };
}

export async function createProviderMedia(
  config: GenerationProviderConfig,
  task: CanvasMediaTaskDescriptor,
  kind: 'image' | 'video'
): Promise<MediaGenerationResult> {
  const imageUrls = [
    ...task.inputs.imageInputs,
    ...task.inputs.styleReferenceInputs,
    ...task.inputs.omniReferenceInputs,
  ].map((item) => item.url);
  if (config.provider === 'cyberbara') {
    return createCyberbaraGeneration({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      nodeType: kind,
      model: task.publicModel,
      prompt: task.prompt,
      inputJson: JSON.stringify({
        ...task.options,
        ...parseProviderInput(config.inputJson),
      }),
    });
  }
  if (isNativeVideoProvider(config.provider) && kind === 'video') {
    const path = config.provider === 'ark' ? '/contents/generations/tasks' : '/video_generation';
    const payload = await videoProviderRequest(config, path, buildNativeVideoBody(config, task, imageUrls));
    return mapNativeVideoResult(config.provider, payload);
  }
  if (config.provider === 'shengsuanyun' && (kind === 'video' || kind === 'image')) {
    const body = kind === 'video' ? buildUnifiedVideoBody(task, imageUrls) : buildUnifiedImageBody(task);
    const payload = await videoProviderRequest(config, '/tasks/generations', body);
    return mapUnifiedVideoResult(payload);
  }
  if (config.provider === 'openai-compatible' && kind === 'image') {
    return runOpenAIImages({
      ...config,
      model: task.model,
      prompt: task.prompt,
      options: task.options,
      imageUrls,
    });
  }
  if (config.provider === 'replicate') {
    const uses = (token: string) => hasMediaPlaceholder(task.options, token);
    if (
      (imageUrls.length > 1 && !uses('$images')) ||
      (task.inputs.videoInputs.length > 1 && !uses('$videos')) ||
      (task.inputs.audioInputs.length > 1 && !uses('$audios')) ||
      (task.inputs.audioInputs.length === 1 &&
        !uses('$audio') &&
        !uses('$audios'))
    ) {
      throw new Error(
        '多参考媒体需在模型参数中用 $images、$videos 或 $audios 映射到该模型的输入字段。'
      );
    }
    const options = expandMediaInput(task.options, task) as Record<
      string,
      unknown
    >;
    // 单张图与单段视频提供默认字段；多模态模型的特殊字段由参数映射覆盖。
    if (
      imageUrls.length &&
      !uses('$image') &&
      !uses('$images') &&
      !['image', 'input_image', 'start_image', 'first_frame_image'].some(
        (key) => key in options
      )
    ) {
      options.image = imageUrls[0];
    }
    if (
      task.inputs.videoInputs.length &&
      !uses('$video') &&
      !uses('$videos') &&
      !('input_video' in options)
    ) {
      options.input_video = task.inputs.videoInputs[0].url;
    }
    const result = await createReplicatePrediction({
      apiToken: config.apiKey,
      baseUrl: config.baseUrl,
      model: task.model,
      prompt: task.prompt,
      inputJson: JSON.stringify({ ...options, prompt: task.prompt }),
    });
    return mapReplicateResult(result);
  }
  throw new Error(`${config.provider} 不支持 ${kind} 生成。`);
}

export function resolveRunConfig(
  settings: ProviderSettings,
  run: CanvasNodeRunRecord
) {
  const kind: GenerationKind =
    run.nodeType === 'image'
      ? 'image'
      : run.nodeType === 'video'
        ? 'video'
        : 'text';
  const provider = run.provider;
  if (
    provider !== 'cyberbara' &&
    provider !== 'replicate' &&
    provider !== 'ark' &&
    provider !== 'minimax' &&
    provider !== 'shengsuanyun'
  ) {
    throw new Error(`运行记录的提供方 ${provider} 不支持异步查询。`);
  }
  const endpoint =
    typeof run.requestPayload?.providerBaseUrl === 'string'
      ? normalizeProviderBaseUrl(run.requestPayload.providerBaseUrl)
      : null;
  const fingerprint = run.requestPayload?.providerKeyFingerprint;
  const matches = (config: GenerationProviderConfig) =>
    config.provider === provider &&
    config.apiKey &&
    (!endpoint || config.baseUrl === endpoint) &&
    (typeof fingerprint !== 'string' ||
      providerKeyFingerprint(config.apiKey) === fingerprint);

  // 只从当前仍可用的匹配凭据读取密钥；不把密钥写入运行记录。
  // 无端点的历史任务来自共享配置，不尝试其他生成类型的独立账号。
  if (endpoint && settings[kind].provider === provider) {
    const config = resolveGenerationConfig(settings, kind);
    if (matches(config)) return config;
  }
  const legacy = resolveGenerationConfig(
    {
      ...settings,
      [kind]: { provider, apiKey: '', baseUrl: '', model: '', inputJson: '' },
    },
    kind
  );
  if (matches(legacy)) return legacy;
  throw new Error(
    '该任务原提供方的凭据或 Base URL 已更改。请恢复原配置后刷新，任务不会转发到其他提供方。'
  );
}

export async function queryProviderMedia(
  config: GenerationProviderConfig,
  taskId: string
): Promise<MediaGenerationResult> {
  if (isNativeVideoProvider(config.provider)) {
    const path = config.provider === 'ark'
      ? `/contents/generations/tasks/${encodeURIComponent(taskId)}`
      : `/query/video_generation/${encodeURIComponent(taskId)}`;
    return mapNativeVideoResult(config.provider, await videoProviderRequest(config, path), taskId);
  }
  if (config.provider === 'shengsuanyun') {
    return mapUnifiedVideoResult(
      await videoProviderRequest(config, `/tasks/generations/${encodeURIComponent(taskId)}`),
      taskId
    );
  }
  if (config.provider === 'cyberbara') {
    return queryCyberbaraTask({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      taskId,
    });
  }
  if (config.provider === 'replicate') {
    return mapReplicateResult(
      await queryReplicatePrediction({
        apiToken: config.apiKey,
        baseUrl: config.baseUrl,
        predictionId: taskId,
      })
    );
  }
  throw new Error(`${config.provider} 不支持异步查询。`);
}

export function assertMediaResult(result: MediaGenerationResult) {
  if (result.status === 'error')
    throw new Error(result.errorMessage || '提供方生成失败或任务被取消。');
  if (result.status === 'success' && !result.outputMediaUrl)
    throw new Error('提供方任务已完成，但没有返回媒体结果。');
  if (result.status === 'running' && !result.predictionId)
    throw new Error('提供方未返回可查询的任务 ID。');
}

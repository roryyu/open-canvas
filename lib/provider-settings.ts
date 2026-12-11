import { z } from 'zod';

import type {
  GenerationKind,
  GenerationProviderConfig,
  GenerationProviderKind,
  ProviderSettings,
} from '@/lib/types';

// 允许把 process.env 或任意键值映射注入进来；测试用可控 env。


export const GENERATION_PROVIDERS: Record<
  GenerationKind,
  GenerationProviderKind[]
> = {
  text: ['openai-compatible', 'openrouter', 'cyberbara'],
  image: ['openai-compatible', 'shengsuanyun', 'replicate', 'cyberbara'],
  video: ['ark', 'minimax', 'shengsuanyun', 'replicate', 'cyberbara'],
};

export const VIDEO_PROVIDER_DEFAULTS = {
  ark: {
    label: 'Ark / BytePlus · Seedance',
    baseUrl: 'https://ark.ap-southeast.bytepluses.com/api/v3',
    models: [
      { label: 'Seedance 2.5', id: 'dreamina-seedance-2-5-260628' },
      { label: 'Seedance 2.0', id: 'dreamina-seedance-2-0-260128' },
    ],
  },
  minimax: {
    label: 'MiniMax · H3 (V2)',
    baseUrl: 'https://api.minimax.io/v2',
    models: [{ label: 'MiniMax H3', id: 'MiniMax-H3' }],
  },
  shengsuanyun: {
    label: '胜算云 · 统一任务网关',
    baseUrl: 'https://router.shengsuanyun.com/api/v1',
    models: [
      { label: 'MiniMax H3', id: 'minimax/minimax-h3' },
      { label: 'Seedance 2.5 Flash', id: 'bytedance/doubao-seedance-2-5-flash' },
    ],
  },
} as const;

// 原生协议 provider（ark / minimax）：走各自厂商的提交与查询端点。
export function isNativeVideoProvider(
  provider: GenerationProviderKind
): provider is 'ark' | 'minimax' {
  return provider === 'ark' || provider === 'minimax';
}

// 拥有预设（label / 默认 Base URL / 模型候选）的视频 provider，供 UI 与默认地址回退使用。
export function isPresetVideoProvider(
  provider: GenerationProviderKind
): provider is keyof typeof VIDEO_PROVIDER_DEFAULTS {
  return (
    provider === 'ark' || provider === 'minimax' || provider === 'shengsuanyun'
  );
}

const defaultGenerationConfig: GenerationProviderConfig = {
  provider: 'cyberbara',
  apiKey: '',
  baseUrl: '',
  model: '',
  inputJson: '',
};

export function parseProviderInput(inputJson: string): Record<string, unknown> {
  const input: unknown = JSON.parse(inputJson.trim() || '{}');
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('模型参数必须是 JSON 对象。');
  }
  return input as Record<string, unknown>;
}

export function normalizeProviderBaseUrl(value: string) {
  const url = new URL(value.trim());
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      'Base URL 必须是 HTTP(S) 地址，且不能包含凭据、查询参数或片段。'
    );
  }
  return url.toString().replace(/\/+$/, '');
}

const generationSchema = z
  .object({
    provider: z.enum([
      'openai-compatible',
      'openrouter',
      'replicate',
      'cyberbara',
      'ark',
      'minimax',
      'shengsuanyun',
    ]),
    apiKey: z.string(),
    baseUrl: z.string(),
    model: z.string(),
    inputJson: z.string(),
  })
  .superRefine((value, ctx) => {
    if (value.baseUrl.trim()) {
      try {
        normalizeProviderBaseUrl(value.baseUrl);
      } catch {
        ctx.addIssue({
          code: 'custom',
          path: ['baseUrl'],
          message:
            'Base URL 必须是有效的 HTTP(S) 地址，不能包含凭据或查询参数。',
        });
      }
    }
    try {
      parseProviderInput(value.inputJson);
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['inputJson'],
        message: '模型参数必须是有效的 JSON 对象。',
      });
    }
  });

export const DEFAULT_PROVIDER_SETTINGS: ProviderSettings = {
  text: { ...defaultGenerationConfig },
  image: { ...defaultGenerationConfig },
  video: { ...defaultGenerationConfig },
  openrouterApiKey: '',
  openrouterBaseUrl: 'https://openrouter.ai/api/v1',
  replicateApiToken: '',
  cyberbaraApiKey: '',
  cyberbaraBaseUrl: 'https://cyberbara.com',
  storageProvider: 'disabled',
  storageS3Endpoint: '',
  storageS3Region: 'auto',
  storageS3AccessKeyId: '',
  storageS3SecretAccessKey: '',
  storageS3Bucket: '',
  storageS3PublicDomain: '',
  storageS3PathPrefix: 'uploads',
};

const baseSchema = z.object({
  text: generationSchema,
  image: generationSchema,
  video: generationSchema,
  openrouterApiKey: z.string(),
  openrouterBaseUrl: z.string(),
  replicateApiToken: z.string(),
  cyberbaraApiKey: z.string(),
  cyberbaraBaseUrl: z.string(),
  storageProvider: z.enum(['disabled', 's3-compatible', 'cyberbara']),
  storageS3Endpoint: z.string(),
  storageS3Region: z.string(),
  storageS3AccessKeyId: z.string(),
  storageS3SecretAccessKey: z.string(),
  storageS3Bucket: z.string(),
  storageS3PublicDomain: z.string(),
  storageS3PathPrefix: z.string(),
});

export const providerSettingsSchema = baseSchema.superRefine((value, ctx) => {
  for (const kind of ['text', 'image', 'video'] as const) {
    if (!GENERATION_PROVIDERS[kind].includes(value[kind].provider)) {
      ctx.addIssue({
        code: 'custom',
        path: [kind, 'provider'],
        message: `该提供方不支持 ${kind}。`,
      });
    }
  }
  if (
    value.openrouterBaseUrl.trim() &&
    !z.url().safeParse(value.openrouterBaseUrl.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['openrouterBaseUrl'],
      message: 'OpenRouter base URL must be a valid URL.',
    });
  }

  if (
    value.cyberbaraBaseUrl.trim() &&
    !z.url().safeParse(value.cyberbaraBaseUrl.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cyberbaraBaseUrl'],
      message: 'Cyberbara base URL must be a valid URL.',
    });
  }

  if (value.storageProvider === 'cyberbara' && !value.cyberbaraApiKey.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cyberbaraApiKey'],
      message: 'Cyberbara API key is required.',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    !value.storageS3Endpoint.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3Endpoint'],
      message: 'S3 endpoint is required.',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    value.storageS3Endpoint.trim() &&
    !z.url().safeParse(value.storageS3Endpoint.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3Endpoint'],
      message: 'S3 endpoint must be a valid URL.',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    !value.storageS3AccessKeyId.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3AccessKeyId'],
      message: 'S3 access key is required.',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    !value.storageS3SecretAccessKey.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3SecretAccessKey'],
      message: 'S3 secret key is required.',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    !value.storageS3Bucket.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3Bucket'],
      message: 'S3 bucket is required.',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    value.storageS3PublicDomain.trim() &&
    !z.url().safeParse(value.storageS3PublicDomain.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3PublicDomain'],
      message: 'Public domain must be a valid URL.',
    });
  }
});

export function normalizeProviderSettings(
  raw: Partial<ProviderSettings> | null | undefined
): ProviderSettings {
  return {
    ...DEFAULT_PROVIDER_SETTINGS,
    ...raw,
    text: { ...defaultGenerationConfig, ...raw?.text },
    image: { ...defaultGenerationConfig, ...raw?.image },
    video: { ...defaultGenerationConfig, ...raw?.video },
  };
}

export interface ProviderSettingsEnv {
  [key: string]: string | undefined;
}

function envValue(env: ProviderSettingsEnv, key: string) {
  const value = env[key];
  return typeof value === 'string' ? value.trim() : '';
}

function readGenerationConfigFromEnv(
  env: ProviderSettingsEnv,
  prefix: 'TEXT' | 'IMAGE' | 'VIDEO',
  kind: GenerationKind
): GenerationProviderConfig | null {
  const provider = envValue(env, `${prefix}_PROVIDER`);
  const apiKey = envValue(env, `${prefix}_API_KEY`);
  const baseUrl = envValue(env, `${prefix}_BASE_URL`);
  const model = envValue(env, `${prefix}_MODEL`);
  const inputJson = envValue(env, `${prefix}_INPUT_JSON`);
  if (!provider && !apiKey && !baseUrl && !model && !inputJson) return null;
  const resolvedProvider = (provider || 'cyberbara') as GenerationProviderKind;
  if (!GENERATION_PROVIDERS[kind].includes(resolvedProvider)) return null;
  return {
    provider: resolvedProvider,
    apiKey,
    baseUrl,
    model,
    inputJson: inputJson || '{}',
  };
}

export function readEnvProviderDefaults(
  env: ProviderSettingsEnv = process.env
): Partial<ProviderSettings> {
  const defaults: Partial<ProviderSettings> = {};
  const text = readGenerationConfigFromEnv(env, 'TEXT', 'text');
  const image = readGenerationConfigFromEnv(env, 'IMAGE', 'image');
  const video = readGenerationConfigFromEnv(env, 'VIDEO', 'video');
  if (text) defaults.text = text;
  if (image) defaults.image = image;
  if (video) defaults.video = video;
  const openrouterApiKey = envValue(env, 'OPENROUTER_API_KEY');
  const openrouterBaseUrl = envValue(env, 'OPENROUTER_BASE_URL');
  const replicateApiToken = envValue(env, 'REPLICATE_API_TOKEN');
  const cyberbaraApiKey = envValue(env, 'CYBERBARA_API_KEY');
  const cyberbaraBaseUrl = envValue(env, 'CYBERBARA_BASE_URL');
  if (openrouterApiKey) defaults.openrouterApiKey = openrouterApiKey;
  if (openrouterBaseUrl) defaults.openrouterBaseUrl = openrouterBaseUrl;
  if (replicateApiToken) defaults.replicateApiToken = replicateApiToken;
  if (cyberbaraApiKey) defaults.cyberbaraApiKey = cyberbaraApiKey;
  if (cyberbaraBaseUrl) defaults.cyberbaraBaseUrl = cyberbaraBaseUrl;
  const storageProvider = envValue(env, 'STORAGE_PROVIDER') as ProviderSettings['storageProvider'];
  if (storageProvider && ['disabled', 's3-compatible', 'cyberbara'].includes(storageProvider)) {
    defaults.storageProvider = storageProvider;
  }
  const storageFields: Array<[
    keyof ProviderSettings,
    string
  ]> = [
    ['storageS3Endpoint', 'STORAGE_S3_ENDPOINT'],
    ['storageS3Region', 'STORAGE_S3_REGION'],
    ['storageS3AccessKeyId', 'STORAGE_S3_ACCESS_KEY_ID'],
    ['storageS3SecretAccessKey', 'STORAGE_S3_SECRET_ACCESS_KEY'],
    ['storageS3Bucket', 'STORAGE_S3_BUCKET'],
    ['storageS3PublicDomain', 'STORAGE_S3_PUBLIC_DOMAIN'],
    ['storageS3PathPrefix', 'STORAGE_S3_PATH_PREFIX'],
  ];
  for (const [field, key] of storageFields) {
    const value = envValue(env, key);
    if (value) (defaults as unknown as Record<string, unknown>)[field] = value;
  }
  return defaults;
}

function isGenerationUntouched(current: GenerationProviderConfig) {
  return (
    current.provider === 'cyberbara' &&
    !current.apiKey.trim() &&
    !current.baseUrl.trim() &&
    !current.model.trim() &&
    !current.inputJson.trim()
  );
}

// 页面/Cookie 已配置的字段优先；未配置的字段回退到 .env，方便部署时免开设置弹窗。
export function applyEnvProviderDefaults(
  settings: ProviderSettings,
  env: ProviderSettingsEnv = process.env
): ProviderSettings {
  const defaults = readEnvProviderDefaults(env);
  if (!Object.keys(defaults).length) return settings;
  const merged: ProviderSettings = { ...settings };
  for (const kind of ['text', 'image', 'video'] as const) {
    const fromEnv = defaults[kind];
    if (fromEnv && isGenerationUntouched(settings[kind])) merged[kind] = fromEnv;
  }
  const scalarFields: Array<keyof ProviderSettings> = [
    'openrouterApiKey',
    'openrouterBaseUrl',
    'replicateApiToken',
    'cyberbaraApiKey',
    'cyberbaraBaseUrl',
    'storageProvider',
    'storageS3Endpoint',
    'storageS3Region',
    'storageS3AccessKeyId',
    'storageS3SecretAccessKey',
    'storageS3Bucket',
    'storageS3PublicDomain',
    'storageS3PathPrefix',
  ];
  for (const field of scalarFields) {
    const fromEnv = defaults[field];
    if (fromEnv === undefined) continue;
    const current = settings[field];
    const isDefault =
      typeof current === 'string'
        ? !current.trim() ||
          current === DEFAULT_PROVIDER_SETTINGS[field]
        : current === DEFAULT_PROVIDER_SETTINGS[field];
    if (isDefault) {
      (merged as unknown as Record<string, unknown>)[field] = fromEnv;
    }
  }
  return merged;
}

export function resolveGenerationConfig(
  settings: ProviderSettings,
  kind: GenerationKind
) {
  const config = normalizeProviderSettings(settings)[kind];
  if (!GENERATION_PROVIDERS[kind].includes(config.provider)) {
    throw new Error(`提供方 ${config.provider} 不支持 ${kind}。`);
  }
  const legacyKey =
    config.provider === 'cyberbara'
      ? settings.cyberbaraApiKey
      : config.provider === 'openrouter'
        ? settings.openrouterApiKey
        : config.provider === 'replicate'
          ? settings.replicateApiToken
          : '';
  const fallbackUrl = isPresetVideoProvider(config.provider)
    ? VIDEO_PROVIDER_DEFAULTS[config.provider].baseUrl
    : config.provider === 'openai-compatible'
      ? 'https://api.openai.com/v1'
      : config.provider === 'openrouter'
        ? settings.openrouterBaseUrl || 'https://openrouter.ai/api/v1'
        : config.provider === 'replicate'
          ? 'https://api.replicate.com/v1'
          : kind === 'text'
            ? 'https://api.kie.ai'
            : settings.cyberbaraBaseUrl || 'https://cyberbara.com';
  return {
    ...config,
    apiKey: config.apiKey.trim() || legacyKey.trim(),
    baseUrl: normalizeProviderBaseUrl(config.baseUrl.trim() || fallbackUrl),
    model: config.model.trim(),
  };
}

export function validateProviderSettings(settings: ProviderSettings) {
  return providerSettingsSchema.safeParse(settings);
}

export function providerSettingsToErrorMap(settings: ProviderSettings) {
  const result = validateProviderSettings(settings);
  if (result.success) {
    return {} as Partial<Record<keyof ProviderSettings, string>>;
  }

  const next: Partial<Record<keyof ProviderSettings, string>> = {};
  for (const issue of result.error.issues) {
    const key = issue.path[0];
    if (typeof key === 'string' && !(key in next)) {
      next[key as keyof ProviderSettings] = issue.message;
    }
  }
  return next;
}

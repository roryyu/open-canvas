import { cookies, headers } from 'next/headers';

import {
  DEFAULT_PROVIDER_SETTINGS,
  applyEnvProviderDefaults,
  normalizeProviderSettings,
  validateProviderSettings,
} from '@/lib/provider-settings';
import type { ProviderSettings } from '@/lib/types';

export const PROVIDER_SETTINGS_COOKIE = 'open_canvas_provider_settings';

function encodeBase64Url(value: string) {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function decodeBase64Url(value: string) {
  return Buffer.from(value, 'base64url').toString('utf8');
}

export function serializeProviderSettingsCookie(settings: ProviderSettings) {
  const normalized = normalizeProviderSettings(settings);
  const compact = Object.fromEntries(
    Object.entries(normalized).filter(
      ([key, value]) =>
        JSON.stringify(value) !==
        JSON.stringify(DEFAULT_PROVIDER_SETTINGS[key as keyof ProviderSettings])
    )
  );
  const value = encodeBase64Url(JSON.stringify(compact));
  if (value.length > 3800) {
    throw new Error(
      '提供方设置超过 Cookie 容量，请精简模型参数或移除未使用的共享 Key。'
    );
  }
  return value;
}

export function parseProviderSettingsCookie(value: string | undefined | null) {
  if (!value) {
    return normalizeProviderSettings(null);
  }

  try {
    const parsed = JSON.parse(
      decodeBase64Url(value)
    ) as Partial<ProviderSettings>;
    const result = validateProviderSettings(normalizeProviderSettings(parsed));
    return result.success ? result.data : normalizeProviderSettings(null);
  } catch {
    return normalizeProviderSettings(null);
  }
}

export async function readProviderSettingsFromCookie() {
  const cookieStore = await cookies();
  const value = cookieStore.get(PROVIDER_SETTINGS_COOKIE)?.value;
  // Cookie 里已填写的字段优先；未填写的字段从 .env 兜底，方便部署时免开设置弹窗。
  return applyEnvProviderDefaults(parseProviderSettingsCookie(value));
}

export async function writeProviderSettingsCookie(settings: ProviderSettings) {
  const cookieStore = await cookies();
  const normalized = normalizeProviderSettings(settings);
  const validation = validateProviderSettings(normalized);
  if (!validation.success) {
    throw validation.error;
  }

  cookieStore.set(
    PROVIDER_SETTINGS_COOKIE,
    serializeProviderSettingsCookie(validation.data),
    {
      httpOnly: true,
      sameSite: 'lax',
      secure: (await headers()).get('x-forwarded-proto') === 'https',
      path: '/',
      maxAge: 60 * 60 * 24 * 30,
    }
  );
}

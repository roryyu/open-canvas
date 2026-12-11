import { normalizeProviderBaseUrl } from '@/lib/provider-settings';

const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

function normalizeBaseUrl(baseUrl?: string) {
  const value = (baseUrl || '').trim();
  return normalizeProviderBaseUrl(value || DEFAULT_OPENROUTER_BASE_URL);
}

function extractText(payload: unknown): string {
  const content = (
    payload as { choices?: Array<{ message?: { content?: unknown } }> }
  )?.choices?.[0]?.message?.content;

  if (typeof content === 'string') {
    return content.trim();
  }

  if (Array.isArray(content)) {
    return content
      .map((item) =>
        item && typeof item === 'object' && 'text' in item
          ? String((item as { text?: string }).text || '')
          : ''
      )
      .join('\n')
      .trim();
  }

  return '';
}

export async function runOpenAICompatibleText({
  apiKey,
  baseUrl,
  model,
  prompt,
  contextText,
  imageUrls = [],
  options = {},
  providerLabel = 'OpenAI compatible',
}: {
  apiKey: string;
  baseUrl?: string;
  model: string;
  prompt: string;
  contextText: string[];
  imageUrls?: string[];
  options?: Record<string, unknown>;
  providerLabel?: string;
}) {
  const normalizedApiKey = apiKey.trim();
  if (!normalizedApiKey) {
    throw new Error(`${providerLabel} API Key 未配置。`);
  }

  const normalizedModel = model.trim();
  if (!normalizedModel) {
    throw new Error('请配置语言模型 ID。');
  }

  const normalizedPrompt = prompt.trim();
  if (!normalizedPrompt) {
    throw new Error('Text node requires a prompt');
  }

  const userMessage = [
    contextText.length > 0
      ? `Upstream context:\n${contextText.join('\n\n---\n\n')}`
      : '',
    normalizedPrompt,
  ]
    .filter(Boolean)
    .join('\n\n');
  const response = await fetch(
    `${normalizeBaseUrl(baseUrl)}/chat/completions`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${normalizedApiKey}`,
        'Content-Type': 'application/json',
        ...(providerLabel === 'OpenRouter'
          ? {
              'HTTP-Referer': 'http://localhost:3000',
              'X-Title': 'open-canvas',
            }
          : {}),
      },
      redirect: 'error',
      body: JSON.stringify({
        ...options,
        model: normalizedModel,
        stream: false,
        messages: [
          {
            role: 'system',
            content:
              'You help creators turn structured workflow context into direct, usable output.',
          },
          {
            role: 'user',
            content: imageUrls.length
              ? [
                  { type: 'text', text: userMessage },
                  ...imageUrls.map((url) => ({
                    type: 'image_url',
                    image_url: { url },
                  })),
                ]
              : userMessage,
          },
        ],
      }),
    }
  );

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    const message =
      (payload as { error?: { message?: string } })?.error?.message ||
      `${providerLabel} request failed with status ${response.status}`;
    throw new Error(message);
  }

  const text = extractText(payload);
  if (!text) {
    throw new Error(`${providerLabel} 返回了空响应。`);
  }

  return {
    text,
    payload,
  };
}

export function runOpenRouterText(
  input: Parameters<typeof runOpenAICompatibleText>[0]
) {
  return runOpenAICompatibleText({ ...input, providerLabel: 'OpenRouter' });
}

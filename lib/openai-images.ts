import { normalizeProviderBaseUrl } from '@/lib/provider-settings';

export async function runOpenAIImages({
  apiKey,
  baseUrl,
  model,
  prompt,
  options,
  imageUrls,
}: {
  apiKey: string;
  baseUrl: string;
  model: string;
  prompt: string;
  options: Record<string, unknown>;
  imageUrls: string[];
}) {
  if (!apiKey.trim() || !model.trim()) {
    throw new Error('请配置图像 API Key 和模型 ID。');
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey.trim()}`,
  };
  let body: BodyInit;
  if (imageUrls.length) {
    const form = new FormData();
    for (const [key, value] of Object.entries(options)) {
      if (value !== null && value !== undefined) {
        form.set(
          key,
          typeof value === 'object' ? JSON.stringify(value) : String(value)
        );
      }
    }
    form.set('model', model);
    form.set('prompt', prompt);
    // 编辑接口只接受文件；下载参考图时不携带提供方凭据。
    for (const [index, url] of imageUrls.entries()) {
      if (!/^https?:\/\//i.test(url) && !/^data:image\//i.test(url)) {
        throw new Error('参考图片必须是 HTTP(S) 地址或 image data URL。');
      }
      const response = await fetch(url, { redirect: 'error' });
      if (!response.ok)
        throw new Error(`无法读取参考图片：HTTP ${response.status}`);
      const image = await response.blob();
      if (!image.type.startsWith('image/') || image.size > 20 * 1024 * 1024) {
        throw new Error('参考图必须是小于 20 MiB 的图片文件。');
      }
      const extension =
        image.type === 'image/jpeg' ? 'jpg' : image.type.split('/')[1] || 'png';
      form.append('image[]', image, `reference-${index}.${extension}`);
    }
    body = form;
  } else {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({ ...options, model, prompt });
  }
  const response = await fetch(
    `${normalizeProviderBaseUrl(baseUrl)}/images/${imageUrls.length ? 'edits' : 'generations'}`,
    { method: 'POST', headers, body, redirect: 'error' }
  );
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      payload?.error?.message || `图像生成失败：HTTP ${response.status}`
    );
  }
  const item = payload?.data?.[0];
  const format =
    options.output_format === 'jpeg'
      ? 'jpeg'
      : options.output_format === 'webp'
        ? 'webp'
        : 'png';
  const outputMediaUrl =
    typeof item?.url === 'string' && item.url
      ? item.url
      : typeof item?.b64_json === 'string' && item.b64_json
        ? `data:image/${format};base64,${item.b64_json}`
        : '';
  if (!outputMediaUrl)
    throw new Error('图像接口未返回 data[0].url 或 data[0].b64_json。');
  return { status: 'success' as const, predictionId: null, outputMediaUrl };
}

import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { uploadCanvasMedia } from '@/lib/uploads';
import { respData, respErr } from '@/shared/lib/resp';

export const runtime = 'nodejs';

const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024;

/**
 * 音频上传（audio 节点的上传模式、拖拽音频建节点）。
 *
 * 应答沿用画布既有契约：{ urls: [...] }，同时带上媒体明细供后续节点使用。
 */
export async function POST(request: Request) {
  try {
    const settings = await readProviderSettingsFromCookie();
    // 先 clone 再读：uploadCanvasMedia 会消费原请求体，之后再 clone 就拿不到表单了。
    const formCopy = request.clone();
    const file = await uploadCanvasMedia({
      request,
      mediaType: 'audio',
      maxSizeBytes: MAX_FILE_SIZE_BYTES,
      settingsOverride: settings,
    });

    let durationSec: number | null = null;
    try {
      const formData = await formCopy.formData();
      const value = Number(formData.get('durationSec'));
      durationSec = Number.isFinite(value) && value > 0 ? value : null;
    } catch {
      durationSec = null;
    }

    return respData({
      urls: [file.url],
      media: {
        url: file.url,
        source: 'uploaded',
        assetId: file.key,
        mimeType: file.contentType,
        size: file.size,
        durationSec,
      },
    });
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : '画布音频上传失败。'
    );
  }
}
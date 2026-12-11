import { respData, respErr } from '@/shared/lib/resp';
import { readLocalFilmTimeline } from '@/shared/services/canvas/local-film-runner';

export const runtime = 'nodejs';

/** 读影片节点当前时间线（在 Studio 里剪完后刷新用）。 */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const canvasId = String(url.searchParams.get('canvasId') || '').trim();
    const nodeId = String(url.searchParams.get('nodeId') || '').trim();
    if (!canvasId || !nodeId) {
      return respErr('invalid_film_timeline_request');
    }

    const timeline = await readLocalFilmTimeline({ canvasId, nodeId });
    return respData(timeline);
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'film_timeline_failed'
    );
  }
}
import { respData, respErr } from '@/shared/lib/resp';
import { openLocalFilmSession } from '@/shared/services/canvas/local-film-runner';

export const runtime = 'nodejs';

/** 打开影片节点的编辑器会话：必要时启动引擎、建项目、导素材、铺时间线。 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      canvasId?: string;
      nodeId?: string;
    };
    const canvasId = String(body.canvasId || '').trim();
    const nodeId = String(body.nodeId || '').trim();
    if (!canvasId || !nodeId) {
      return respErr('invalid_film_session_request');
    }

    const session = await openLocalFilmSession({ canvasId, nodeId });
    return respData(session);
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'film_session_failed'
    );
  }
}
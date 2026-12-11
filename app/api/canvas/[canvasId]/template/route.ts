import { respData, respErr } from '@/shared/lib/resp';
import { parseCanvasGraphPayload } from '@/shared/lib/canvas/validation';
import {
  findLocalCanvasDocumentById,
  publishLocalCanvasTemplate,
} from '@/shared/models/local-canvas-store';

export const runtime = 'nodejs';

/** 把当前画布发布成本地模板，返回可分享的链接键。 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ canvasId: string }> }
) {
  try {
    const { canvasId } = await params;
    const canvas = await findLocalCanvasDocumentById(canvasId);
    if (!canvas) {
      return respErr('canvas not found');
    }

    const body = (await request.json().catch(() => ({}))) as {
      title?: string;
      graph?: unknown;
    };
    const parsed = parseCanvasGraphPayload(body.graph ?? canvas.graph);
    if (!parsed.ok) {
      return respErr(parsed.code);
    }

    const template = await publishLocalCanvasTemplate({
      canvasId,
      title: typeof body.title === 'string' ? body.title : canvas.title,
      graph: parsed.graph,
    });

    return respData({ template });
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'share_template_failed'
    );
  }
}
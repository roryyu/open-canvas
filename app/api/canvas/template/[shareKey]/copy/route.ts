import { respData, respErr } from '@/shared/lib/resp';
import { copyLocalCanvasTemplateToCanvas } from '@/shared/models/local-canvas-store';

export const runtime = 'nodejs';

/** 用模板新建一个画布副本。 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ shareKey: string }> }
) {
  try {
    const { shareKey } = await params;
    const canvas = await copyLocalCanvasTemplateToCanvas(shareKey);
    if (!canvas) {
      return respErr('template not found');
    }

    return respData({ canvas });
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'copy_template_failed'
    );
  }
}
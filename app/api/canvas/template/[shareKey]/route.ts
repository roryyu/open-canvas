import { respData, respErr } from '@/shared/lib/resp';
import { findLocalCanvasTemplateByShareKey } from '@/shared/models/local-canvas-store';

export const runtime = 'nodejs';

/** 分享页读模板。 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ shareKey: string }> }
) {
  const { shareKey } = await params;
  const template = await findLocalCanvasTemplateByShareKey(shareKey);
  if (!template) {
    return respErr('template not found');
  }

  return respData({ template });
}
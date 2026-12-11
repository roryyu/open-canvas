import { notFound } from 'next/navigation';

import { CanvasTemplatePage } from '@/components/canvas-template-page';
import { findLocalCanvasTemplateByShareKey } from '@/shared/models/local-canvas-store';

export const dynamic = 'force-dynamic';

export default async function CanvasTemplateSharePage({
  params,
}: {
  params: Promise<{ shareKey: string }>;
}) {
  const { shareKey } = await params;
  const template = await findLocalCanvasTemplateByShareKey(shareKey);

  if (!template) {
    notFound();
  }

  return <CanvasTemplatePage template={template} />;
}
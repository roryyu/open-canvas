'use client';

/**
 * 模板分享页：展示一份已发布的本地模板，并把它复制成一个新画布。
 *
 * 本地壳没有账号体系，模板存在本机数据库里；链接在同一台机器上可用，
 * 跨机器分享走画布的 JSON 导出/导入。
 */

import { useState } from 'react';
import { ArrowLeft, Copy, LoaderCircle } from 'lucide-react';
import { useLocale } from 'next-intl';
import { toast } from 'sonner';

import { Link, useRouter } from '@/i18n/navigation';
import { LazyVideo } from '@/shared/blocks/common/lazy-video';
import { Badge } from '@/shared/components/ui/badge';
import { Button } from '@/shared/components/ui/button';
import {
  canvasT,
  getCanvasNodeTypeLabel,
  localizeCanvasNodeTitle,
} from '@/shared/lib/canvas/i18n';
import { useCanvasTranslations } from '@/shared/lib/canvas/use-canvas-translations';
import { getMediaDisplayUrl } from '@/shared/lib/media-url';
import type { CanvasTemplateRecord } from '@/shared/lib/canvas/types';

export function CanvasTemplatePage({
  template,
}: {
  template: CanvasTemplateRecord;
}) {
  const t = useCanvasTranslations();
  const locale = useLocale();
  const router = useRouter();
  const [copying, setCopying] = useState(false);

  const handleUseTemplate = async () => {
    try {
      setCopying(true);
      const response = await fetch(
        `/api/canvas/template/${encodeURIComponent(template.shareKey)}/copy`,
        { method: 'POST' }
      );
      const json = await response.json();
      if (!response.ok || json.code !== 0 || !json.data?.canvas?.id) {
        throw new Error(json.message || 'copy_template_failed');
      }

      toast.success(canvasT(t, 'toast.importCanvasSuccess', { title: template.title }));
      router.push(`/canvas/${json.data.canvas.id}`);
      router.refresh();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : canvasT(t, 'toast.shareTemplateFailed')
      );
    } finally {
      setCopying(false);
    }
  };

  const preview = template.preview;
  const publishedAt = template.publishedAt
    ? new Date(template.publishedAt).toLocaleDateString(
        locale === 'zh' ? 'zh-CN' : 'en',
        { year: 'numeric', month: 'short', day: 'numeric' }
      )
    : '—';

  return (
    <div className="min-h-screen bg-[#090909] text-white">
      <div className="mx-auto max-w-5xl px-6 py-10">
        <Link
          href="/canvas"
          className="inline-flex items-center gap-2 text-sm text-white/60 transition hover:text-white"
        >
          <ArrowLeft className="size-4" />
          {canvasT(t, 'common.back')}
        </Link>

        <div className="mt-6 space-y-4 rounded-[24px] border border-white/10 bg-black px-6 py-8 shadow-2xl shadow-black/30">
          <Badge className="bg-white/10 text-white hover:bg-white/10">
            {canvasT(t, 'template.badge')}
          </Badge>
          <h1 className="text-3xl font-semibold md:text-4xl">
            {template.title}
          </h1>
          <p className="max-w-2xl text-sm text-white/70 md:text-base">
            {canvasT(t, 'template.subtitle')}
          </p>

          <div className="grid gap-3 sm:grid-cols-4">
            {[
              { label: canvasT(t, 'template.nodeCount'), value: preview.nodeCount },
              {
                label: canvasT(t, 'template.imageVideoCount'),
                value: preview.imageCount + preview.videoCount,
              },
              { label: canvasT(t, 'template.copyCount'), value: template.copyCount },
              { label: canvasT(t, 'template.publishedAt'), value: publishedAt },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3"
              >
                <div className="text-xs text-white/45">{item.label}</div>
                <div className="mt-1 text-lg font-semibold">{item.value}</div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Button
              type="button"
              onClick={() => void handleUseTemplate()}
              disabled={copying}
              className="rounded-full bg-white text-black hover:bg-white/90"
            >
              {copying ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <Copy className="size-4" />
              )}
              {copying
                ? canvasT(t, 'template.copyingTemplate')
                : canvasT(t, 'template.useTemplate')}
            </Button>
            <span className="text-xs text-white/45">
              {canvasT(t, 'template.useNowDescription')}
            </span>
          </div>
        </div>

        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="overflow-hidden rounded-[24px] border border-white/10 bg-black">
            {preview.heroMedia?.url && preview.heroNodeType === 'image' ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={getMediaDisplayUrl(
                  preview.heroMedia.thumbnailUrl || preview.heroMedia.url
                )}
                alt={preview.heroTitle || template.title}
                className="h-full max-h-[420px] w-full object-cover"
              />
            ) : preview.heroMedia?.url && preview.heroNodeType === 'video' ? (
              <LazyVideo
                src={getMediaDisplayUrl(preview.heroMedia.url)}
                muted
                playsInline
                controls
                className="h-full max-h-[420px] w-full object-cover"
              />
            ) : (
              <div className="flex min-h-[220px] items-center justify-center p-6 text-sm text-white/40">
                {preview.textSnippet || canvasT(t, 'template.noPreviewText')}
              </div>
            )}
          </div>

          <div className="rounded-[24px] border border-white/10 bg-black p-5">
            <Badge className="bg-white/10 text-white hover:bg-white/10">
              {canvasT(t, 'template.nodesBadge')}
            </Badge>
            <h2 className="mt-3 text-sm font-semibold">
              {canvasT(t, 'template.nodesTitle')}
            </h2>
            {template.graph.nodes.length === 0 ? (
              <p className="mt-3 text-sm text-white/45">
                {canvasT(t, 'template.noNodes')}
              </p>
            ) : (
              <ul className="mt-3 space-y-2">
                {template.graph.nodes.map((node) => (
                  <li
                    key={node.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-white/8 bg-white/[0.03] px-3 py-2 text-sm"
                  >
                    <span className="min-w-0 truncate">
                      {localizeCanvasNodeTitle(
                        t,
                        node.type,
                        String(
                          (node.data as { title?: unknown } | undefined)?.title ||
                            ''
                        )
                      )}
                    </span>
                    <span className="shrink-0 text-xs text-white/45">
                      {getCanvasNodeTypeLabel(t, node.type)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
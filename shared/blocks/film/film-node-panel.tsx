'use client';

/**
 * 影片节点的操作面板：素材铺轨、打开剪辑器、渲染成片。
 *
 * 剪辑本身在 OpenFilm Studio 里做（FilmEditorDialog 内嵌），这里只管画布侧的三件事：
 * 交付参数、时间线概览、成片产物。所有引擎交互都经 /api/film/*，面板不直接认识引擎。
 */

import { useCallback, useState } from 'react';
import { Clapperboard, Download, LoaderCircle, Scissors } from 'lucide-react';

import { FilmEditorDialog } from '@/shared/blocks/film/film-editor-dialog';
import { Button } from '@/shared/components/ui/button';
import { Progress } from '@/shared/components/ui/progress';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui/select';
import { canvasT, type CanvasTranslator } from '@/shared/lib/canvas/i18n';
import type { CanvasFilmNodeData, CanvasNodePatch } from '@/shared/lib/canvas/types';
import {
  FILM_STAGE_PRESETS,
  type FilmSession,
  type FilmTimeline,
} from '@/shared/lib/film/types';

const CODEC_OPTIONS = ['h264', 'hevc', 'vp9', 'prores4444'] as const;
const FPS_OPTIONS = ['24', '25', '30', '50', '60'];

async function readJson<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as {
    code: number;
    message: string;
    data?: T;
  };
  if (payload.code !== 0) {
    throw new Error(payload.message || '请求失败');
  }
  return payload.data as T;
}

export function FilmNodePanel({
  canvasId,
  nodeId,
  nodeData,
  executing,
  onChange,
  onServerPatch,
  onRun,
  t,
}: {
  canvasId: string;
  nodeId: string;
  nodeData: CanvasFilmNodeData;
  executing: boolean;
  onChange: (patch: Partial<CanvasFilmNodeData>) => void;
  /** 服务端已经写过的变更（项目引用）连同修订号一起回填，避免多余的版本冲突。 */
  onServerPatch: (payload: {
    patch: CanvasNodePatch;
    revision: number | null;
  }) => void;
  onRun: () => void;
  t: CanvasTranslator;
}) {
  const [editorOpen, setEditorOpen] = useState(false);
  const [session, setSession] = useState<FilmSession | null>(null);
  const [timeline, setTimeline] = useState<FilmTimeline | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openEditor = useCallback(async () => {
    setEditorOpen(true);
    setLoading(true);
    setError(null);
    try {
      const next = await readJson<FilmSession>(
        await fetch('/api/film/session', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ canvasId, nodeId }),
        })
      );
      setSession(next);
      setTimeline(next.timeline);
      if (next.project.projectId !== nodeData.project?.projectId) {
        onServerPatch({
          patch: { nodeId, filmProject: next.project },
          revision: next.revision,
        });
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  }, [canvasId, nodeId, nodeData.project?.projectId, onServerPatch]);

  const refreshTimeline = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const query = new URLSearchParams({ canvasId, nodeId });
      const next = await readJson<FilmTimeline>(
        await fetch(`/api/film/timeline?${query.toString()}`)
      );
      setTimeline(next);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  }, [canvasId, nodeId]);

  const activeTimeline = timeline ?? session?.timeline ?? null;
  const clipCount = activeTimeline
    ? activeTimeline.tracks.reduce((sum, track) => sum + track.clips.length, 0)
    : 0;
  const stageValue = `${nodeData.stageWidth}x${nodeData.stageHeight}`;
  const output = nodeData.film;

  return (
    <div className="space-y-3">
      <div className="rounded-[22px] border border-violet-300/15 bg-violet-300/[0.06] p-3 text-sm leading-6 text-white/70">
        {canvasT(t, 'film.hint')}
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="space-y-1.5 text-xs text-white/55">
          <span>{canvasT(t, 'film.stage')}</span>
          <Select
            value={stageValue}
            onValueChange={(value) => {
              const preset = FILM_STAGE_PRESETS.find(
                (item) => `${item.width}x${item.height}` === value
              );
              if (preset) {
                onChange({
                  stageWidth: preset.width,
                  stageHeight: preset.height,
                });
              }
            }}
          >
            <SelectTrigger className="w-full border-white/10 bg-black/35 text-white">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-white/10 bg-[#121214] text-white">
              {FILM_STAGE_PRESETS.map((preset) => (
                <SelectItem
                  key={preset.label}
                  value={`${preset.width}x${preset.height}`}
                >
                  {preset.label} · {preset.width}×{preset.height}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>

        <label className="space-y-1.5 text-xs text-white/55">
          <span>{canvasT(t, 'film.fps')}</span>
          <Select
            value={nodeData.exportFps}
            onValueChange={(value) => onChange({ exportFps: value })}
          >
            <SelectTrigger className="w-full border-white/10 bg-black/35 text-white">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-white/10 bg-[#121214] text-white">
              {FPS_OPTIONS.map((fps) => (
                <SelectItem key={fps} value={fps}>
                  {fps} fps
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>

        <label className="space-y-1.5 text-xs text-white/55">
          <span>{canvasT(t, 'film.codec')}</span>
          <Select
            value={nodeData.exportCodec}
            onValueChange={(value) =>
              onChange({
                exportCodec: value as CanvasFilmNodeData['exportCodec'],
              })
            }
          >
            <SelectTrigger className="w-full border-white/10 bg-black/35 text-white">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-white/10 bg-[#121214] text-white">
              {CODEC_OPTIONS.map((codec) => (
                <SelectItem key={codec} value={codec}>
                  {codec.toUpperCase()}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[11px] text-white/45">
        <Clapperboard className="size-3.5" />
        {activeTimeline
          ? canvasT(t, 'film.timelineSummary', {
              clips: clipCount,
              duration: activeTimeline.durationSec.toFixed(1),
              tracks: activeTimeline.tracks.length,
            })
          : canvasT(t, 'film.timelineUnknown')}
      </div>

      {error ? (
        <p className="text-xs leading-5 text-rose-300">{error}</p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          className="border-white/10 bg-white/5 text-white hover:bg-white/10"
          onClick={() => void openEditor()}
          disabled={loading}
        >
          {loading ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <Scissors className="size-4" />
          )}
          {canvasT(t, 'film.openEditor')}
        </Button>
        <Button
          type="button"
          className="bg-white text-black hover:bg-white/90"
          onClick={onRun}
          disabled={executing}
        >
          {executing ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <Clapperboard className="size-4" />
          )}
          {executing
            ? canvasT(t, 'film.rendering')
            : canvasT(t, 'film.render')}
        </Button>
      </div>

      {executing ? (
        <Progress
          value={nodeData.status === 'running' ? 60 : 20}
          className="h-1.5 bg-white/8 [&>[data-slot=progress-indicator]]:bg-violet-400"
        />
      ) : null}

      {output?.url ? (
        <div className="space-y-2">
          <video
            className="block w-full rounded-[18px] border border-white/10 bg-black"
            src={output.url}
            controls
            playsInline
          />
          <a
            href={output.url}
            download
            className="inline-flex items-center gap-1.5 text-xs text-white/60 underline-offset-4 hover:text-white hover:underline"
          >
            <Download className="size-3.5" />
            {canvasT(t, 'film.download')}
          </a>
        </div>
      ) : null}

      <FilmEditorDialog
        open={editorOpen}
        onOpenChange={(open) => {
          setEditorOpen(open);
          // 关闭剪辑器后把最新时间线读回来，画布上的概览跟着更新。
          if (!open && session) {
            void refreshTimeline();
          }
        }}
        session={session}
        title={nodeData.title}
        loading={loading}
        error={error}
        onRefresh={() => void refreshTimeline()}
        t={t}
      />
    </div>
  );
}
'use client';

/**
 * 内嵌 OpenFilm Studio 的剪辑器。
 *
 * 画布不重写时间线编辑器：Studio 本身就是完整的剪辑器（时间线、字幕、特效、调色、人物抠像），
 * 这里只把它按会话地址嵌进来，并在关闭后把最新时间线读回画布。
 */

import { LoaderCircle, RefreshCw, X } from 'lucide-react';

import { Button } from '@/shared/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@/shared/components/ui/dialog';
import { canvasT } from '@/shared/lib/canvas/i18n';
import type { CanvasTranslator } from '@/shared/lib/canvas/i18n';
import type { FilmSession } from '@/shared/lib/film/types';

export function FilmEditorDialog({
  open,
  onOpenChange,
  session,
  title,
  loading,
  error,
  onRefresh,
  t,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: FilmSession | null;
  title: string;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  t: CanvasTranslator;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        fullScreen
        className="flex flex-col overflow-hidden border-0 bg-[#0b0b0d] text-white"
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-4 py-2.5">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{title}</div>
            <div className="truncate text-[11px] text-white/45">
              {session
                ? canvasT(t, 'film.editorSubtitle', {
                    duration: session.timeline.durationSec.toFixed(1),
                    clips: session.timeline.tracks.reduce(
                      (sum, track) => sum + track.clips.length,
                      0
                    ),
                  })
                : canvasT(t, 'film.editorStarting')}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="border-white/10 bg-white/5 text-white hover:bg-white/10"
              onClick={onRefresh}
              disabled={loading}
            >
              {loading ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" />
              )}
              {canvasT(t, 'film.refreshTimeline')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="text-white/70 hover:bg-white/10 hover:text-white"
              onClick={() => onOpenChange(false)}
              aria-label={canvasT(t, 'common.cancel')}
            >
              <X className="size-4" />
            </Button>
          </div>
        </div>

        <div className="relative min-h-0 flex-1 bg-black">
          {error ? (
            <div className="flex h-full items-center justify-center p-6">
              <p className="max-w-lg text-center text-sm leading-6 text-rose-300">
                {error}
              </p>
            </div>
          ) : session ? (
            <iframe
              key={session.editorUrl}
              src={session.editorUrl}
              title={title}
              className="h-full w-full border-0"
              allow="clipboard-read; clipboard-write; fullscreen"
            />
          ) : (
            <div className="flex h-full items-center justify-center gap-2 text-sm text-white/55">
              <LoaderCircle className="size-4 animate-spin" />
              {canvasT(t, 'film.editorStarting')}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
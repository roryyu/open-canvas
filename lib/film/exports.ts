/**
 * 导出（把剪辑渲染成成片）：交给引擎的作业队列，画布只轮询作业状态。
 *
 * 产物落在影片项目自己的 renders/ 下，画布通过 /api/film/media 取流播放，
 * 不依赖引擎的预览源是否还开着。
 */

import path from 'node:path';

import { studioCall, type RunningFilmEngine } from '@/lib/film/engine';
import type {
  FilmExportJob,
  FilmExportRequest,
  FilmExportStatus,
} from '@/shared/lib/film/types';

interface RawExportJob {
  id?: string;
  status?: string;
  progress?: number;
  phase?: string | null;
  framesDone?: number;
  framesTotal?: number;
  etaMs?: number | null;
  outputs?: string[];
  bytes?: number | null;
  error?: string;
}

const STATUSES: FilmExportStatus[] = [
  'waiting',
  'running',
  'done',
  'failed',
  'cancelled',
];

export function mapFilmExportJob(raw: RawExportJob): FilmExportJob {
  const status = STATUSES.includes(raw.status as FilmExportStatus)
    ? (raw.status as FilmExportStatus)
    : 'waiting';
  return {
    id: String(raw.id ?? ''),
    status,
    progress:
      typeof raw.progress === 'number' && Number.isFinite(raw.progress)
        ? Math.max(0, Math.min(1, raw.progress))
        : 0,
    phase: typeof raw.phase === 'string' ? raw.phase : null,
    framesDone: Number(raw.framesDone) || 0,
    framesTotal: Number(raw.framesTotal) || 0,
    etaMs:
      typeof raw.etaMs === 'number' && Number.isFinite(raw.etaMs)
        ? raw.etaMs
        : null,
    outputs: Array.isArray(raw.outputs) ? raw.outputs.map(String) : [],
    bytes:
      typeof raw.bytes === 'number' && Number.isFinite(raw.bytes)
        ? raw.bytes
        : null,
    error: typeof raw.error === 'string' && raw.error ? raw.error : null,
  };
}

/** 项目内存放成片的位置。 */
export function filmRendersDir(projectPath: string): string {
  return path.join(projectPath, 'renders');
}

function exportAsk(request: FilmExportRequest): Record<string, unknown> {
  const ask: Record<string, unknown> = {
    kind: 'video',
    codec: request.codec,
    fps: request.fps,
  };
  if (request.frame && request.frame !== 'native') {
    ask.frame = request.frame;
  }
  if (request.shortEdge > 0) {
    ask.shortEdge = Math.round(request.shortEdge);
  }
  return ask;
}

/** 排一次导出；产物写进项目自己的 renders/。 */
export async function startFilmExport({
  engine,
  projectId,
  projectPath,
  request,
}: {
  engine: RunningFilmEngine;
  projectId: string;
  projectPath: string;
  request: FilmExportRequest;
}): Promise<FilmExportJob> {
  const answer = await studioCall<{ exports?: RawExportJob[] }>(
    engine,
    `/api/projects/${encodeURIComponent(projectId)}/exports`,
    {
      method: 'POST',
      body: { jobs: [exportAsk(request)], folder: filmRendersDir(projectPath) },
      timeoutMs: 60_000,
    }
  );
  const job = answer.exports?.[0];
  if (!job?.id) {
    throw new Error('影片引擎没有接受这次导出。');
  }
  return mapFilmExportJob(job);
}

/** 查一次导出作业；引擎重启后查不到旧作业，返回 null。 */
export async function readFilmExportJob(
  engine: RunningFilmEngine,
  projectId: string,
  jobId: string
): Promise<FilmExportJob | null> {
  const answer = await studioCall<{ exports?: RawExportJob[] }>(
    engine,
    `/api/projects/${encodeURIComponent(projectId)}/exports?view=queue`,
    { timeoutMs: 30_000 }
  );
  const job = (answer.exports ?? []).find((item) => item.id === jobId);
  return job ? mapFilmExportJob(job) : null;
}

export async function cancelFilmExport(
  engine: RunningFilmEngine,
  projectId: string,
  jobId: string
): Promise<void> {
  await studioCall(
    engine,
    `/api/projects/${encodeURIComponent(projectId)}/exports/${encodeURIComponent(jobId)}`,
    { method: 'DELETE', timeoutMs: 30_000 }
  );
}
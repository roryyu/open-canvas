/**
 * 画布节点 ↔ 影片项目：目录归属、素材落盘、film.html 的读与写。
 *
 * 一个 film 节点对应一个影片项目目录（data/films/<canvasId>/<nodeId>），里面是引擎认识的
 * film.html + assets/。画布侧的媒体地址在这里被下载成项目内的文件，之后引擎只认项目内的相对路径。
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  filmProjectDir,
  type FilmEngineConfig,
} from '@/lib/film/config';
import {
  studioCall,
  type RunningFilmEngine,
} from '@/lib/film/engine';
import {
  mapStudioFilm,
  type StudioFilmPayload,
} from '@/shared/lib/film/timeline';
import { filmAssetPath } from '@/shared/lib/film/material';
import type {
  CanvasFilmProject,
  FilmMaterial,
  FilmTimeline,
} from '@/shared/lib/film/types';

const FILM_FILE = 'film.html';

interface OpenProjectAnswer {
  project: { id: string; name: string; path: string };
  url: string;
}

interface ProjectAnswer extends StudioFilmPayload {
  project: { id: string; name: string; path: string };
  folder: string;
  doc?: {
    stage?: { w?: unknown; h?: unknown };
    tracks?: Array<{ clips?: Array<{ src?: unknown; time?: unknown }> }>;
  } | null;
}

function emptyFilmHtml(width: number, height: number): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${Math.round(width)}, height=${Math.round(height)}">
</head>
<body>
</body>
</html>
`;
}

/** 建好项目目录并让引擎打开它；已经存在就沿用，不覆盖用户剪好的时间线。 */
export async function ensureFilmProject({
  config,
  engine,
  canvasId,
  nodeId,
  stage,
}: {
  config: FilmEngineConfig;
  engine: RunningFilmEngine;
  canvasId: string;
  nodeId: string;
  stage: { width: number; height: number };
}): Promise<{ project: CanvasFilmProject; editorUrl: string }> {
  const dir = filmProjectDir(config, canvasId, nodeId);
  await mkdir(path.join(dir, 'assets'), { recursive: true });
  const filmFile = path.join(dir, FILM_FILE);
  if (!existsSync(filmFile)) {
    await writeFile(filmFile, emptyFilmHtml(stage.width, stage.height), 'utf8');
  }

  const opened = await studioCall<OpenProjectAnswer>(engine, '/api/open', {
    method: 'POST',
    // fallback 0：不要引擎替我们弹浏览器，编辑器由画布内嵌展示。
    body: { path: dir, fallback: 0, now: false },
  });

  return {
    project: {
      projectId: opened.project.id,
      name: opened.project.name,
      path: opened.project.path,
    },
    editorUrl: opened.url,
  };
}

async function materialBytes(url: string): Promise<Uint8Array> {
  if (url.startsWith('data:')) {
    const comma = url.indexOf(',');
    if (comma < 0) {
      throw new Error('素材 data URL 无效。');
    }
    const meta = url.slice(5, comma);
    const body = url.slice(comma + 1);
    return new Uint8Array(
      Buffer.from(body, /;base64$/i.test(meta) ? 'base64' : 'utf8')
    );
  }
  if (/^https?:\/\//i.test(url)) {
    const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) {
      throw new Error(`素材下载失败（${res.status}）：${url}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }
  throw new Error(`无法读取素材地址：${url}`);
}

interface ProbeAnswer {
  duration?: number;
  width?: number;
  height?: number;
  audio?: boolean;
}

/** 问引擎素材自身多长（它用 ffprobe），用于把片段长度算准。 */
export async function probeFilmAsset(
  engine: RunningFilmEngine,
  projectId: string,
  assetPath: string
): Promise<number | null> {
  try {
    const facts = await studioCall<ProbeAnswer>(
      engine,
      `/api/projects/${encodeURIComponent(projectId)}/media?what=probe&path=${encodeURIComponent(assetPath)}`,
      { timeoutMs: 30_000 }
    );
    const duration = Number(facts?.duration);
    return Number.isFinite(duration) && duration > 0 ? duration : null;
  } catch {
    return null;
  }
}

/**
 * 素材台账：记在项目目录旁边（不进项目，引擎不会把它当成项目文件）。
 * 同一个节点同一个地址已经落盘过就不重复下载，开剪辑器与渲染才不会反复搬大视频。
 */
interface MaterialRecord {
  url: string;
  assetPath: string;
  durationSec: number | null;
}

function materialManifestPath(projectDir: string): string {
  return `${projectDir}.materials.json`;
}

async function readMaterialManifest(
  projectDir: string
): Promise<Record<string, MaterialRecord>> {
  try {
    const parsed = JSON.parse(
      await readFile(materialManifestPath(projectDir), 'utf8')
    ) as Record<string, MaterialRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** 把画布素材导入项目，并补上引擎量出来的时长。 */
export async function importFilmMaterials({
  engine,
  projectId,
  projectDir,
  materials,
}: {
  engine: RunningFilmEngine;
  projectId: string;
  projectDir: string;
  materials: FilmMaterial[];
}): Promise<FilmMaterial[]> {
  const manifest = await readMaterialManifest(projectDir);
  const landed: FilmMaterial[] = [];
  let changed = false;

  for (const material of materials) {
    const assetPath = filmAssetPath(material);
    const previous = manifest[material.nodeId];
    if (
      previous &&
      previous.url === material.url &&
      previous.assetPath === assetPath &&
      existsSync(path.join(projectDir, assetPath))
    ) {
      landed.push({ ...material, assetPath, durationSec: previous.durationSec });
      continue;
    }

    const bytes = await materialBytes(material.url);
    await studioCall(
      engine,
      `/api/projects/${encodeURIComponent(projectId)}/files?path=${encodeURIComponent(assetPath)}`,
      {
        method: 'PUT',
        raw: bytes,
        contentType: 'application/octet-stream',
        timeoutMs: 300_000,
      }
    );
    const durationSec =
      material.kind === 'image'
        ? null
        : ((await probeFilmAsset(engine, projectId, assetPath)) ??
          material.durationSec);
    landed.push({ ...material, assetPath, durationSec });
    manifest[material.nodeId] = { url: material.url, assetPath, durationSec };
    changed = true;
  }

  if (changed) {
    await writeFile(
      materialManifestPath(projectDir),
      JSON.stringify(manifest, null, 2),
      'utf8'
    );
  }
  return landed;
}

/** 读时间线：顺带量出没有显式区间的片段有多长。 */
export async function readFilmTimeline(
  engine: RunningFilmEngine,
  projectId: string
): Promise<FilmTimeline> {
  const answer = await studioCall<ProjectAnswer>(
    engine,
    `/api/projects/${encodeURIComponent(projectId)}`
  );
  const durations: Record<string, number> = {};
  const pending = new Set<string>();
  for (const track of answer.doc?.tracks ?? []) {
    for (const clip of track.clips ?? []) {
      const src = String(clip.src ?? '');
      const hasEnd = Array.isArray(clip.time) && clip.time.length === 2;
      if (src && !hasEnd && !/^https?:/i.test(src)) {
        pending.add(src);
      }
    }
  }
  await Promise.all(
    [...pending].map(async (src) => {
      const duration = await probeFilmAsset(engine, projectId, src);
      if (duration != null) {
        durations[src] = duration;
      }
    })
  );
  return mapStudioFilm(answer, durations);
}

/** 按修订号写时间线；引擎发现冲突会带上最新修订号报错。 */
export async function applyFilmOps(
  engine: RunningFilmEngine,
  projectId: string,
  base: string | null,
  ops: unknown[]
): Promise<FilmTimeline> {
  await studioCall(
    engine,
    `/api/projects/${encodeURIComponent(projectId)}/edit`,
    { method: 'POST', body: { base, ops } }
  );
  return readFilmTimeline(engine, projectId);
}
/**
 * film.html 的读侧映射与素材铺设：纯函数，不碰网络与文件，便于单测。
 *
 * 引擎（OpenFilm Studio）用 `doc` 描述一份剪辑；画布只认识这里映射出的 FilmTimeline。
 * 素材铺设只做一件事：把画布上游节点产出的媒体按顺序放到时间线上，已经铺过的不重复铺。
 */

import type {
  FilmClipKind,
  FilmMaterial,
  FilmTimeline,
  FilmTimelineClip,
  FilmTimelineTrack,
} from '@/shared/lib/film/types';

const VIDEO_EXT = new Set(['mp4', 'mov', 'webm', 'm4v', 'mkv', 'avi']);
const IMAGE_EXT = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'avif',
  'svg',
  'bmp',
]);
const SOUND_EXT = new Set([
  'mp3',
  'wav',
  'm4a',
  'aac',
  'ogg',
  'flac',
  'opus',
  'aiff',
]);

/** 素材在影片项目里的默认停留时长（静态图没有自己的结尾）。 */
export const FILM_STILL_SECONDS = 4;

function extensionOf(src: string): string {
  const path = String(src || '').split(/[?#]/)[0];
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** 一段素材是什么：与引擎 film-doc 的 clipKind 同口径。 */
export function filmClipKind(src: string, soundOnly = false): FilmClipKind {
  if (soundOnly) {
    return 'sound';
  }
  const ext = extensionOf(src);
  if (ext === 'html' || ext === 'htm') {
    return 'page';
  }
  if (VIDEO_EXT.has(ext)) {
    return 'video';
  }
  if (SOUND_EXT.has(ext)) {
    return 'sound';
  }
  if (IMAGE_EXT.has(ext)) {
    return 'still';
  }
  return 'page';
}

function roundSeconds(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function normalizeSpeed(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : 1;
}

/** 一段在影片上的时长；素材自身无结尾且未给区间时为 null。 */
export function filmClipLength(
  clip: { src?: unknown; time?: unknown; speed?: unknown; sound?: unknown },
  nativeSec: number | null
): number | null {
  const speed = normalizeSpeed(clip.speed);
  const time = Array.isArray(clip.time) ? clip.time : null;
  const from =
    time && typeof time[0] === 'number' && Number.isFinite(time[0])
      ? time[0]
      : 0;
  if (time && typeof time[1] === 'number' && Number.isFinite(time[1])) {
    return roundSeconds(Math.max(0, (time[1] - from) / speed));
  }
  if (filmClipKind(String(clip.src ?? ''), clip.sound === true) === 'still') {
    return null;
  }
  if (nativeSec != null && Number.isFinite(nativeSec)) {
    return roundSeconds(Math.max(0, (nativeSec - from) / speed));
  }
  return null;
}

interface StudioClip {
  id?: unknown;
  src?: unknown;
  at?: unknown;
  time?: unknown;
  speed?: unknown;
  volume?: unknown;
  disabled?: unknown;
  sound?: unknown;
}

interface StudioTrack {
  clips?: unknown;
  hidden?: unknown;
  muted?: unknown;
  locked?: unknown;
  captions?: { src?: unknown } | null;
}

/** 引擎应答里与读侧有关的部分。 */
export interface StudioFilmPayload {
  rev?: unknown;
  doc?: { stage?: { w?: unknown; h?: unknown }; tracks?: unknown } | null;
  problems?: unknown;
}

/**
 * 把引擎的 film 应答映射成画布的时间线。
 * @param nativeDurations 素材自身的时长（秒），按项目内相对路径查；缺省则该段长度未知。
 */
export function mapStudioFilm(
  payload: StudioFilmPayload,
  nativeDurations: Record<string, number> = {}
): FilmTimeline {
  const doc = payload.doc ?? null;
  const stageW = Number(doc?.stage?.w);
  const stageH = Number(doc?.stage?.h);
  const tracks: FilmTimelineTrack[] = [];
  let durationSec = 0;

  const rawTracks = Array.isArray(doc?.tracks) ? doc.tracks : [];
  rawTracks.forEach((rawTrack, index) => {
    const track = (rawTrack ?? {}) as StudioTrack;
    const rawClips = Array.isArray(track.clips) ? track.clips : [];
    const clips: FilmTimelineClip[] = rawClips.map((rawClip, clipIndex) => {
      const clip = (rawClip ?? {}) as StudioClip;
      const src = String(clip.src ?? '');
      const at =
        typeof clip.at === 'number' && Number.isFinite(clip.at) ? clip.at : 0;
      const length = filmClipLength(clip, nativeDurations[src] ?? null);
      if (length != null) {
        durationSec = Math.max(durationSec, at + length);
      }
      return {
        id: String(clip.id ?? `clip-${index}-${clipIndex}`),
        kind: filmClipKind(src, clip.sound === true),
        src,
        at: roundSeconds(at),
        length,
        track: index,
        speed: normalizeSpeed(clip.speed),
        volume:
          typeof clip.volume === 'number' && Number.isFinite(clip.volume)
            ? clip.volume
            : null,
        disabled: clip.disabled === true,
      };
    });

    tracks.push({
      index,
      hidden: track.hidden === true,
      muted: track.muted === true,
      locked: track.locked === true,
      captionsSrc:
        track.captions && typeof track.captions.src === 'string'
          ? track.captions.src
          : null,
      clips,
    });
  });

  return {
    rev: typeof payload.rev === 'string' ? payload.rev : '',
    stage: {
      width: Number.isFinite(stageW) && stageW > 0 ? stageW : 1920,
      height: Number.isFinite(stageH) && stageH > 0 ? stageH : 1080,
    },
    durationSec: roundSeconds(durationSec),
    tracks,
    problems: Array.isArray(payload.problems)
      ? payload.problems.map((item) => String(item))
      : [],
  };
}

/** 素材铺设产生的一步编辑（引擎 ops 协议的最小子集）。 */
export interface FilmInsertOp {
  op: 'insert';
  clip: {
    src: string;
    id: string;
    time?: [number, number];
    volume?: number;
  };
  at: number;
  track: number | { insert: number };
}

/** 画布节点 id 变成引擎认得的片段 id：字母开头，只留字母数字与连字符。 */
export function filmClipIdFor(nodeId: string): string {
  const safe = String(nodeId || '')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 48);
  return `m-${safe || 'clip'}`;
}

/**
 * 把素材铺到时间线上：画面在第 0 轨首尾相接，声音在其后一轨从 0 起首尾相接。
 * 已经在影片里的素材（按片段 id 认）跳过，因此重复执行是幂等的。
 */
export function buildMaterialInsertOps(
  timeline: FilmTimeline,
  materials: FilmMaterial[],
  stillSeconds: number = FILM_STILL_SECONDS
): FilmInsertOp[] {
  const present = new Set(
    timeline.tracks.flatMap((track) => track.clips.map((clip) => clip.id))
  );
  const ops: FilmInsertOp[] = [];

  const pictureTrack = 0;
  const soundTrack = 1;
  // 轨道数随着本次铺设增长：ops 按顺序落地，新建的轨道后面的素材才能直接用下标。
  let trackCount = timeline.tracks.length;
  const trackFor = (index: number): number | { insert: number } => {
    if (index < trackCount) {
      return index;
    }
    const insert = trackCount;
    trackCount += 1;
    return { insert };
  };

  let pictureEnd = timeline.tracks[pictureTrack]
    ? timeline.tracks[pictureTrack].clips.reduce(
        (end, clip) => Math.max(end, clip.at + (clip.length ?? 0)),
        0
      )
    : 0;
  let soundEnd = timeline.tracks[soundTrack]
    ? timeline.tracks[soundTrack].clips.reduce(
        (end, clip) => Math.max(end, clip.at + (clip.length ?? 0)),
        0
      )
    : 0;

  for (const material of materials) {
    const id = filmClipIdFor(material.nodeId);
    if (present.has(id)) {
      continue;
    }
    present.add(id);

    if (material.kind === 'audio') {
      const clip: FilmInsertOp['clip'] = { src: material.assetPath, id };
      if (material.durationSec != null && material.durationSec > 0) {
        clip.time = [0, roundSeconds(material.durationSec)];
      }
      ops.push({
        op: 'insert',
        clip,
        at: roundSeconds(soundEnd),
        track: trackFor(soundTrack),
      });
      soundEnd += material.durationSec ?? 0;
      continue;
    }

    const clip: FilmInsertOp['clip'] = { src: material.assetPath, id };
    if (material.kind === 'image') {
      clip.time = [0, stillSeconds];
    } else if (material.durationSec != null && material.durationSec > 0) {
      clip.time = [0, roundSeconds(material.durationSec)];
    }
    ops.push({
      op: 'insert',
      clip,
      at: roundSeconds(pictureEnd),
      track: trackFor(pictureTrack),
    });
    pictureEnd +=
      material.kind === 'image' ? stillSeconds : (material.durationSec ?? 0);
  }

  return ops;
}
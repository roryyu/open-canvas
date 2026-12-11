/**
 * 影片引擎（OpenFilm Studio）与画布之间的契约。
 *
 * 这里只放「两侧都要认识」的数据形状：服务端适配层（lib/film）把 Studio 的 HTTP 应答映射成这些类型，
 * 前端只消费这些类型，不直接认识 Studio 的接口。引擎自身的协议细节留在 lib/film 内。
 */

/** 画布节点能交给影片引擎的素材种类。 */
export type FilmMaterialKind = 'image' | 'video' | 'audio';

/** 一份素材：画布侧的地址 + 落进影片项目后的相对路径。 */
export interface FilmMaterial {
  nodeId: string;
  kind: FilmMaterialKind;
  /** 画布侧媒体地址（远端 URL 或 data URL）。 */
  url: string;
  /** 影片项目内的相对路径，例如 assets/<nodeId>.mp4。 */
  assetPath: string;
  title: string;
  durationSec: number | null;
}

/** 影片项目在画布侧的持久引用。editorUrl 含启动密钥，只在会话应答里出现，不落库。 */
export interface CanvasFilmProject {
  projectId: string;
  name: string;
  /** 影片项目目录的绝对路径（本机）。 */
  path: string;
}

/** 一次编辑器会话：把 Studio 的地址交给前端 iframe。 */
export interface FilmSession {
  project: CanvasFilmProject;
  /** 带启动密钥的 Studio 地址，仅本机可用。 */
  editorUrl: string;
  /** 项目文件的只读预览源。 */
  filmOrigin: string;
  timeline: FilmTimeline;
  materials: FilmMaterial[];
  /** 打开会话可能写入项目引用，带回最新修订号供画布对齐。 */
  revision: number | null;
}

export type FilmClipKind = 'page' | 'video' | 'still' | 'sound';

/** 时间线上的一段，按影片时间（秒）描述。 */
export interface FilmTimelineClip {
  id: string;
  kind: FilmClipKind;
  src: string;
  /** 在影片上的起点。 */
  at: number;
  /** 在影片上的时长；素材本身无结尾且未给区间时为 null。 */
  length: number | null;
  track: number;
  speed: number;
  volume: number | null;
  disabled: boolean;
}

export interface FilmTimelineTrack {
  index: number;
  hidden: boolean;
  muted: boolean;
  locked: boolean;
  /** 字幕轨：没有片段，只有 WebVTT。 */
  captionsSrc: string | null;
  clips: FilmTimelineClip[];
}

/** film.html 的读侧视图。 */
export interface FilmTimeline {
  /** film.html 文本的修订号，写操作要带上它。 */
  rev: string;
  stage: { width: number; height: number };
  /** 影片总长（字幕轨不计）。 */
  durationSec: number;
  tracks: FilmTimelineTrack[];
  problems: string[];
}

export type FilmExportStatus =
  | 'waiting'
  | 'running'
  | 'done'
  | 'failed'
  | 'cancelled';

/** 一次导出（渲染成片）作业。 */
export interface FilmExportJob {
  id: string;
  status: FilmExportStatus;
  /** 0–1。 */
  progress: number;
  phase: string | null;
  framesDone: number;
  framesTotal: number;
  etaMs: number | null;
  /** 产物文件的绝对路径。 */
  outputs: string[];
  bytes: number | null;
  error: string | null;
}

/** 导出参数：只暴露画布需要的那几项，其余走引擎默认。 */
export interface FilmExportRequest {
  codec: 'h264' | 'hevc' | 'vp9' | 'prores4444';
  fps: number;
  /** 交付画幅比例，例如 16:9；native 表示沿用影片自身。 */
  frame: string;
  /** 短边像素；0 表示沿用影片自身尺寸。 */
  shortEdge: number;
}

export const DEFAULT_FILM_EXPORT: FilmExportRequest = {
  codec: 'h264',
  fps: 30,
  frame: 'native',
  shortEdge: 0,
};

export const FILM_STAGE_PRESETS = [
  { label: '16:9', width: 1920, height: 1080 },
  { label: '9:16', width: 1080, height: 1920 },
  { label: '1:1', width: 1080, height: 1080 },
  { label: '4:5', width: 1080, height: 1350 },
] as const;
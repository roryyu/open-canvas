/**
 * 素材落点：画布媒体地址 → 影片项目内的相对路径。纯函数，服务端与描述符构建共用。
 */

import type { FilmMaterial } from '@/shared/lib/film/types';

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
};

const FALLBACK_EXT: Record<FilmMaterial['kind'], string> = {
  image: 'png',
  video: 'mp4',
  audio: 'mp3',
};

function extFor(url: string, kind: FilmMaterial['kind']): string {
  const fromMime = url.match(/^data:([^;]+);/)?.[1];
  if (fromMime && MIME_EXT[fromMime]) {
    return MIME_EXT[fromMime];
  }
  const clean = url.split(/[?#]/)[0];
  const dot = clean.lastIndexOf('.');
  const ext = dot > 0 ? clean.slice(dot + 1).toLowerCase() : '';
  return /^[a-z0-9]{1,5}$/.test(ext) ? ext : FALLBACK_EXT[kind];
}

/** 一个节点一个文件：重复导入覆盖同名文件，时间线上的引用不变。 */
export function filmAssetPath(
  material: Pick<FilmMaterial, 'nodeId' | 'kind' | 'url'>
): string {
  const safeId =
    String(material.nodeId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) ||
    'asset';
  return `assets/${safeId}.${extFor(material.url, material.kind)}`;
}
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

import {
  filmProjectDir,
  resolveFilmEngineConfig,
} from '@/lib/film/config';

export const runtime = 'nodejs';

const CONTENT_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.m4v': 'video/x-m4v',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

/**
 * 取影片项目里的一个文件（成片、素材）。
 *
 * 只允许读项目目录内的相对路径；支持 Range，浏览器才能拖动播放进度。
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const canvasId = String(url.searchParams.get('canvasId') || '').trim();
  const nodeId = String(url.searchParams.get('nodeId') || '').trim();
  const relativePath = String(url.searchParams.get('path') || '').trim();

  if (!canvasId || !nodeId || !relativePath) {
    return new Response('missing parameters', { status: 400 });
  }

  const root = filmProjectDir(resolveFilmEngineConfig(), canvasId, nodeId);
  const target = path.resolve(root, relativePath);
  if (target !== root && !target.startsWith(root + path.sep)) {
    return new Response('forbidden', { status: 403 });
  }

  let info;
  try {
    info = await stat(target);
  } catch {
    return new Response('not found', { status: 404 });
  }
  if (!info.isFile()) {
    return new Response('not found', { status: 404 });
  }

  const contentType =
    CONTENT_TYPES[path.extname(target).toLowerCase()] ||
    'application/octet-stream';
  const range = request.headers.get('range');
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;

  if (match && (match[1] || match[2])) {
    const start = match[1] ? Number(match[1]) : Math.max(0, info.size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(Number(match[2]), info.size - 1) : info.size - 1;
    if (!Number.isFinite(start) || start >= info.size || end < start) {
      return new Response(null, {
        status: 416,
        headers: { 'content-range': `bytes */${info.size}` },
      });
    }
    const stream = createReadStream(target, { start, end });
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: 206,
      headers: {
        'content-type': contentType,
        'content-length': String(end - start + 1),
        'content-range': `bytes ${start}-${end}/${info.size}`,
        'accept-ranges': 'bytes',
        'cache-control': 'private, max-age=3600',
      },
    });
  }

  const stream = createReadStream(target);
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    status: 200,
    headers: {
      'content-type': contentType,
      'content-length': String(info.size),
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=3600',
    },
  });
}
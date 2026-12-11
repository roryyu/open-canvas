/**
 * 影片引擎的进程生命周期与 HTTP 客户端。
 *
 * OpenFilm Studio 是「一台机器一个」的独立 Node 进程：它自己写 run.json 公布地址与启动密钥，
 * 崩溃后由自己的 supervisor 拉起。这里只做三件事：找到它、必要时启动它、带着密钥调它的 API。
 * 引擎的协议细节（路由、字段）只在本目录内出现。
 */

import { spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  filmEngineAvailability,
  type FilmEngineConfig,
} from '@/lib/film/config';

export interface RunningFilmEngine {
  origin: string;
  filmOrigin: string;
  key: string;
  version: string | null;
}

interface RunFile {
  pid?: number;
  supervisor?: number;
  origin?: string;
  filmOrigin?: string;
  key?: string;
  version?: string;
}

export class FilmEngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FilmEngineError';
  }
}

function runFilePath(config: FilmEngineConfig): string {
  return path.join(config.homeDir, 'run.json');
}

function readRunFile(config: FilmEngineConfig): RunFile | null {
  try {
    return JSON.parse(readFileSync(runFilePath(config), 'utf8')) as RunFile;
  } catch {
    return null;
  }
}

async function health(
  origin: string,
  ms = 1500
): Promise<{ version: string | null; filmOrigin: string } | null> {
  try {
    const res = await fetch(`${origin}/api/health`, {
      signal: AbortSignal.timeout(ms),
    });
    if (!res.ok) {
      return null;
    }
    const said = (await res.json()) as {
      product?: string;
      version?: string;
      filmOrigin?: string;
    };
    if (said?.product !== 'openfilm-studio' || !said.filmOrigin) {
      return null;
    }
    return {
      version: typeof said.version === 'string' ? said.version : null,
      filmOrigin: said.filmOrigin,
    };
  } catch {
    return null;
  }
}

function alive(pid: number | undefined): boolean {
  if (!pid) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** run.json 指着的引擎是否真的在应答。 */
async function runningEngine(
  config: FilmEngineConfig
): Promise<RunningFilmEngine | null> {
  const run = readRunFile(config);
  if (!run?.origin || !run.key) {
    return null;
  }
  const said = await health(run.origin);
  if (!said) {
    return null;
  }
  return {
    origin: run.origin,
    filmOrigin: run.filmOrigin || said.filmOrigin,
    key: run.key,
    version: said.version,
  };
}

function startEngine(config: FilmEngineConfig): void {
  const logsDir = path.join(config.homeDir, 'logs');
  mkdirSync(logsDir, { recursive: true });
  const log = openSync(path.join(logsDir, 'studio.log'), 'a');
  const child = spawn(
    process.execPath,
    [path.join(config.sourceDir, 'studio/server/main.mjs')],
    {
      cwd: config.sourceDir,
      detached: true,
      stdio: ['ignore', log, log],
      env: {
        ...process.env,
        OPENFILM_HOME: config.homeDir,
        OPENFILM_STUDIO_PORT: String(config.port),
        OPENFILM_NO_UPDATE_CHECK: '1',
      },
    }
  );
  child.unref();
}

/** 同一次启动只跑一遍：并发请求共享一个 Promise（跨 HMR 也共享）。 */
const globalStore = globalThis as unknown as {
  __openCanvasFilmEngine?: Map<string, Promise<RunningFilmEngine>>;
};

function inflight(): Map<string, Promise<RunningFilmEngine>> {
  if (!globalStore.__openCanvasFilmEngine) {
    globalStore.__openCanvasFilmEngine = new Map();
  }
  return globalStore.__openCanvasFilmEngine;
}

async function ensureEngine(
  config: FilmEngineConfig
): Promise<RunningFilmEngine> {
  const availability = filmEngineAvailability(config);
  if (!availability.ok) {
    throw new FilmEngineError(availability.reason || '影片引擎不可用。');
  }

  const found = await runningEngine(config);
  if (found) {
    return found;
  }

  // run.json 指着一个还在重启的 supervisor：等它回来，不另起一个。
  const run = readRunFile(config);
  if (alive(run?.supervisor)) {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      const back = await runningEngine(config);
      if (back) {
        return back;
      }
    }
  }

  mkdirSync(config.homeDir, { recursive: true });
  startEngine(config);

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const up = await runningEngine(config);
    if (up) {
      return up;
    }
  }
  throw new FilmEngineError(
    `影片引擎启动超时，查看日志：${path.join(config.homeDir, 'logs/studio.log')}`
  );
}

/** 找到（必要时启动）影片引擎。 */
export function ensureFilmEngine(
  config: FilmEngineConfig
): Promise<RunningFilmEngine> {
  const key = `${config.homeDir}\0${config.port}`;
  const pending = inflight().get(key);
  if (pending) {
    return pending;
  }
  const task = ensureEngine(config).finally(() => {
    inflight().delete(key);
  });
  inflight().set(key, task);
  return task;
}

export interface StudioCallOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** 原始字节体（导入素材用），与 body 二选一。 */
  raw?: Uint8Array;
  contentType?: string;
  timeoutMs?: number;
}

/** 带启动密钥调引擎 API；非 2xx 抛出引擎自己的说明。 */
export async function studioCall<T = unknown>(
  engine: RunningFilmEngine,
  apiPath: string,
  options: StudioCallOptions = {}
): Promise<T> {
  const method = options.method || 'GET';
  const headers: Record<string, string> = { 'x-studio-key': engine.key };
  let payload: BodyInit | undefined;
  if (options.raw) {
    headers['content-type'] = options.contentType || 'application/octet-stream';
    payload = Buffer.from(options.raw);
  } else if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(options.body);
  }

  const res = await fetch(`${engine.origin}${apiPath}`, {
    method,
    headers,
    body: payload,
    signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const message =
      (parsed as { error?: string } | null)?.error ||
      `影片引擎应答 ${res.status}`;
    throw new FilmEngineError(message);
  }
  return parsed as T;
}
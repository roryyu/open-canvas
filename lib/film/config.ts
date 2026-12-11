/**
 * 影片引擎的位置与运行参数。
 *
 * open-canvas 不 import openfilm 的代码：引擎是一个独立的 Node 进程（OpenFilm Studio），
 * 这里只解析「它在哪、用哪个端口、状态与项目放哪」。所有变量都有默认值，开箱即用。
 */

import { existsSync } from 'node:fs';
import path from 'node:path';

export interface FilmEngineConfig {
  /** openfilm 包目录（含 studio/server/main.mjs）。 */
  sourceDir: string;
  /** 引擎自己的状态目录（run.json、日志、导出默认位置）。 */
  homeDir: string;
  /** 编辑器与 API 的端口；预览源用 port+1。 */
  port: number;
  /** 画布影片项目的工作区根目录。 */
  workspaceRoot: string;
}

const DEFAULT_PORT = 4747;

function positivePort(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536
    ? parsed
    : fallback;
}

export function resolveFilmEngineConfig(): FilmEngineConfig {
  const cwd = process.cwd();
  const sourceDir = path.resolve(
    cwd,
    process.env.OPENFILM_SOURCE?.trim() || '../openfilm/packages/openfilm'
  );
  const homeDir = path.resolve(
    cwd,
    process.env.OPENFILM_HOME?.trim() || 'data/openfilm-home'
  );
  const workspaceRoot = path.resolve(
    cwd,
    process.env.FILM_WORKSPACE_ROOT?.trim() || 'data/films'
  );

  return {
    sourceDir,
    homeDir,
    port: positivePort(process.env.OPENFILM_STUDIO_PORT, DEFAULT_PORT),
    workspaceRoot,
  };
}

/** 引擎是否装好了：源码在、Studio UI 构建过。缺什么直接说清楚，不静默降级。 */
export function filmEngineAvailability(config: FilmEngineConfig): {
  ok: boolean;
  reason: string | null;
} {
  if (!existsSync(path.join(config.sourceDir, 'studio/server/main.mjs'))) {
    return {
      ok: false,
      reason: `未找到 OpenFilm 引擎源码（${config.sourceDir}）。设置 OPENFILM_SOURCE 指向 openfilm 包目录。`,
    };
  }
  if (
    !existsSync(path.join(config.sourceDir, 'node_modules/playwright-core'))
  ) {
    return {
      ok: false,
      reason: `OpenFilm 引擎依赖未安装：在 ${config.sourceDir} 执行 npm install。`,
    };
  }
  if (!existsSync(path.join(config.sourceDir, 'studio/ui/dist/index.html'))) {
    return {
      ok: false,
      reason: `OpenFilm Studio 界面未构建：在 ${config.sourceDir} 执行 npm run build:ui。`,
    };
  }
  return { ok: true, reason: null };
}

/** 一个画布节点对应的影片项目目录。 */
export function filmProjectDir(
  config: FilmEngineConfig,
  canvasId: string,
  nodeId: string
): string {
  const safe = (value: string) =>
    String(value || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'x';
  return path.join(config.workspaceRoot, safe(canvasId), safe(nodeId));
}
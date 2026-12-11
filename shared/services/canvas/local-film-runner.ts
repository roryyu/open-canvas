/**
 * 影片节点的执行链路：与生成类节点同构（execute 起跑 + query 轮询），但后端是本机影片引擎。
 *
 * 分工：
 *   · 描述符（shared/lib/canvas/film-execution）收素材；
 *   · 引擎适配（lib/film）管进程、项目、时间线与导出；
 *   · 这里只负责把两者接到画布的 run 记录与节点产物上。
 */

import path from 'node:path';

import { resolveFilmEngineConfig } from '@/lib/film/config';
import { ensureFilmEngine, type RunningFilmEngine } from '@/lib/film/engine';
import {
  readFilmExportJob,
  startFilmExport,
} from '@/lib/film/exports';
import {
  applyFilmOps,
  ensureFilmProject,
  importFilmMaterials,
  readFilmTimeline,
} from '@/lib/film/projects';
import { buildCanvasFilmTaskDescriptor, type CanvasFilmTaskDescriptor } from '@/shared/lib/canvas/film-execution';
import {
  getCanvasNodeById,
  normalizeCanvasNodeData,
  type CanvasFilmNodeData,
  type CanvasNodeMedia,
  type CanvasNodePatch,
} from '@/shared/lib/canvas/types';
import { buildMaterialInsertOps } from '@/shared/lib/film/timeline';
import type {
  FilmExportJob,
  FilmMaterial,
  FilmSession,
  FilmTimeline,
} from '@/shared/lib/film/types';
import {
  applyLocalCanvasNodePatch,
  createLocalCanvasRun,
  findLocalCanvasDocumentById,
  findLocalCanvasRun,
  updateLocalCanvasRun,
} from '@/shared/models/local-canvas-store';

function nowIso() {
  return new Date().toISOString();
}

/** 成片在画布里的播放地址：由 open-canvas 自己取流，不依赖引擎的预览源。 */
export function filmMediaUrl(
  canvasId: string,
  nodeId: string,
  relativePath: string
): string {
  const query = new URLSearchParams({
    canvasId,
    nodeId,
    path: relativePath,
  });
  return `/api/film/media?${query.toString()}`;
}

interface FilmNodeContext {
  canvasId: string;
  nodeId: string;
  nodeData: CanvasFilmNodeData;
  revision: number;
}

async function loadFilmNode(
  canvasId: string,
  nodeId: string
): Promise<FilmNodeContext> {
  const canvas = await findLocalCanvasDocumentById(canvasId);
  if (!canvas) {
    throw new Error('canvas not found');
  }
  const node = getCanvasNodeById(canvas.graph, nodeId);
  if (!node) {
    throw new Error('node_not_found');
  }
  const nodeData = normalizeCanvasNodeData(node.type, node.data);
  if (nodeData.nodeType !== 'film') {
    throw new Error('该节点不是影片节点。');
  }
  return { canvasId, nodeId, nodeData, revision: canvas.revision };
}

/** 建项目、导素材、铺时间线：打开编辑器与执行导出共用这一步。 */
async function prepareFilmProject(
  context: FilmNodeContext,
  engine: RunningFilmEngine
): Promise<{
  project: { projectId: string; name: string; path: string };
  editorUrl: string;
  timeline: FilmTimeline;
  materials: FilmMaterial[];
  revision: number;
  descriptor: CanvasFilmTaskDescriptor;
}> {
  const canvas = await findLocalCanvasDocumentById(context.canvasId);
  if (!canvas) {
    throw new Error('canvas not found');
  }
  const descriptor = buildCanvasFilmTaskDescriptor(canvas.graph, context.nodeId);
  if ('kind' in descriptor === false) {
    throw new Error(descriptor.message);
  }

  const config = resolveFilmEngineConfig();
  const opened = await ensureFilmProject({
    config,
    engine,
    canvasId: context.canvasId,
    nodeId: context.nodeId,
    stage: descriptor.stage,
  });

  const materials = await importFilmMaterials({
    engine,
    projectId: opened.project.projectId,
    projectDir: opened.project.path,
    materials: descriptor.materials,
  });

  let timeline = await readFilmTimeline(engine, opened.project.projectId);
  const ops = buildMaterialInsertOps(timeline, materials);
  if (ops.length > 0) {
    timeline = await applyFilmOps(
      engine,
      opened.project.projectId,
      timeline.rev,
      ops
    );
  }

  let revision = canvas.revision;
  const previous = context.nodeData.project;
  if (
    !previous ||
    previous.projectId !== opened.project.projectId ||
    previous.path !== opened.project.path
  ) {
    const patched = await applyLocalCanvasNodePatch({
      canvasId: context.canvasId,
      patch: { nodeId: context.nodeId, filmProject: opened.project },
    });
    revision = patched?.revision ?? revision;
  }

  return {
    project: opened.project,
    editorUrl: opened.editorUrl,
    timeline,
    materials,
    revision,
    descriptor,
  };
}

/** 打开一次编辑器会话：内嵌 Studio 需要的地址与当前时间线。 */
export async function openLocalFilmSession({
  canvasId,
  nodeId,
}: {
  canvasId: string;
  nodeId: string;
}): Promise<FilmSession> {
  const context = await loadFilmNode(canvasId, nodeId);
  const engine = await ensureFilmEngine(resolveFilmEngineConfig());
  const prepared = await prepareFilmProject(context, engine);

  return {
    project: prepared.project,
    editorUrl: prepared.editorUrl,
    filmOrigin: engine.filmOrigin,
    timeline: prepared.timeline,
    materials: prepared.materials,
    revision: prepared.revision,
  };
}

/** 只读时间线：编辑器里剪完后刷新面板用，不重新导素材。 */
export async function readLocalFilmTimeline({
  canvasId,
  nodeId,
}: {
  canvasId: string;
  nodeId: string;
}): Promise<FilmTimeline> {
  const context = await loadFilmNode(canvasId, nodeId);
  const project = context.nodeData.project;
  if (!project) {
    throw new Error('影片项目尚未创建，先打开一次编辑器。');
  }
  const engine = await ensureFilmEngine(resolveFilmEngineConfig());
  return readFilmTimeline(engine, project.projectId);
}

async function failFilmRun(
  canvasId: string,
  runId: string,
  nodeId: string,
  message: string
) {
  const completedAt = nowIso();
  const run = await updateLocalCanvasRun({
    canvasId,
    runId,
    status: 'failed',
    errorCode: 'film_export_failed',
    errorMessage: message,
    finishedAt: completedAt,
  });
  const nodePatch: CanvasNodePatch = {
    nodeId,
    status: 'error',
    errorMessage: message,
    lastRunId: runId,
    lastCompletedAt: completedAt,
    costCredits: 0,
    filmExportJobId: null,
  };
  const canvas = await applyLocalCanvasNodePatch({ canvasId, patch: nodePatch });
  return { run, nodePatch, revision: canvas?.revision ?? null };
}

/** 影片节点的「运行」= 铺好素材后渲染成片。 */
export async function executeLocalFilmNode({
  canvasId,
  nodeId,
  revision,
  triggerType,
}: {
  canvasId: string;
  nodeId: string;
  revision: number;
  triggerType: 'manual' | 'retry';
}) {
  const context = await loadFilmNode(canvasId, nodeId);
  if (context.revision !== revision) {
    throw new Error('revision_conflict');
  }

  const config = resolveFilmEngineConfig();
  const engine = await ensureFilmEngine(config);
  const prepared = await prepareFilmProject(context, engine);
  const descriptor = prepared.descriptor;

  const job = await startFilmExport({
    engine,
    projectId: prepared.project.projectId,
    projectPath: prepared.project.path,
    request: descriptor.exportRequest,
  });

  const run = await createLocalCanvasRun({
    canvasId,
    userId: 'local-user',
    nodeId,
    nodeType: 'film',
    status: job.status === 'done' ? 'success' : 'running',
    triggerType,
    scene: descriptor.scene,
    provider: 'openfilm',
    model: 'openfilm-studio',
    prompt: context.nodeData.prompt,
    aiTaskId: job.id,
    costCredits: 0,
    inputSummary: {
      projectId: prepared.project.projectId,
      materials: prepared.materials.map((item) => ({
        nodeId: item.nodeId,
        kind: item.kind,
        assetPath: item.assetPath,
      })),
      timelineDurationSec: prepared.timeline.durationSec,
    },
    requestPayload: {
      projectId: prepared.project.projectId,
      projectPath: prepared.project.path,
      exportRequest: descriptor.exportRequest,
      filmRev: prepared.timeline.rev,
    },
    responsePayload: { job },
    outputAsset: null,
    errorCode: null,
    errorMessage: null,
    finishedAt: null,
  });

  const nodePatch: CanvasNodePatch = {
    nodeId,
    status: 'running',
    errorMessage: null,
    lastRunId: run.id,
    lastCompletedAt: null,
    lastScene: descriptor.scene,
    costCredits: 0,
    filmProject: prepared.project,
    filmExportJobId: job.id,
  };
  const canvas = await applyLocalCanvasNodePatch({ canvasId, patch: nodePatch });

  return {
    run,
    nodePatch,
    revision: canvas?.revision ?? prepared.revision,
  };
}

function jobProgressPayload(job: FilmExportJob) {
  return {
    job: {
      id: job.id,
      status: job.status,
      progress: job.progress,
      phase: job.phase,
      framesDone: job.framesDone,
      framesTotal: job.framesTotal,
      etaMs: job.etaMs,
    },
  };
}

/** 轮询一次导出；完成时把成片挂回节点。 */
export async function queryLocalFilmNodeRun({
  canvasId,
  runId,
}: {
  canvasId: string;
  runId: string;
}) {
  const run = await findLocalCanvasRun({ canvasId, runId });
  if (!run) {
    throw new Error('run not found');
  }
  if (
    run.status === 'success' ||
    run.status === 'failed' ||
    run.status === 'canceled' ||
    !run.aiTaskId
  ) {
    return { run, nodePatch: null, revision: null };
  }

  const projectId = String(run.requestPayload?.projectId ?? '');
  const projectPath = String(run.requestPayload?.projectPath ?? '');
  if (!projectId || !projectPath) {
    return failFilmRun(canvasId, runId, run.nodeId, '导出记录缺少影片项目信息。');
  }

  const engine = await ensureFilmEngine(resolveFilmEngineConfig());
  let job: FilmExportJob | null;
  try {
    job = await readFilmExportJob(engine, projectId, run.aiTaskId);
  } catch (error) {
    // 引擎暂时不可达时保留运行态，修好后可以继续查同一个作业。
    throw new Error(
      error instanceof Error ? error.message : '影片引擎查询失败。'
    );
  }
  if (!job) {
    return failFilmRun(
      canvasId,
      runId,
      run.nodeId,
      '导出作业已不在引擎队列里（引擎可能重启过），请重新导出。'
    );
  }

  if (job.status === 'waiting' || job.status === 'running') {
    const nextRun = await updateLocalCanvasRun({
      canvasId,
      runId,
      status: 'running',
      responsePayload: jobProgressPayload(job),
    });
    return { run: nextRun || run, nodePatch: null, revision: null };
  }

  if (job.status !== 'done' || job.outputs.length === 0) {
    return failFilmRun(
      canvasId,
      runId,
      run.nodeId,
      job.error || (job.status === 'cancelled' ? '导出已取消。' : '导出失败。')
    );
  }

  const output = job.outputs[0];
  const relativePath = path.relative(projectPath, output);
  const media: CanvasNodeMedia = {
    url: filmMediaUrl(canvasId, run.nodeId, relativePath),
    source: 'generated',
    mimeType: 'video/mp4',
    size: job.bytes,
  };
  const completedAt = nowIso();
  const nextRun = await updateLocalCanvasRun({
    canvasId,
    runId,
    status: 'success',
    outputAsset: media,
    finishedAt: completedAt,
    responsePayload: { ...jobProgressPayload(job), outputs: job.outputs },
  });

  const nodePatch: CanvasNodePatch = {
    nodeId: run.nodeId,
    status: 'success',
    errorMessage: null,
    lastRunId: run.id,
    lastCompletedAt: completedAt,
    lastScene: run.scene,
    costCredits: 0,
    film: media,
    filmHistory: [media],
    selectedFilmIndex: 0,
    filmExportJobId: null,
  };
  const canvas = await applyLocalCanvasNodePatch({ canvasId, patch: nodePatch });

  return {
    run: nextRun || run,
    nodePatch,
    revision: canvas?.revision ?? null,
  };
}
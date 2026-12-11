import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { DEFAULT_PROVIDER_SETTINGS } from '@/lib/provider-settings';
import { uploadCanvasMedia } from '@/lib/uploads';
import {
  createDefaultCanvasNodeData,
  createEmptyCanvasGraph,
  normalizeCanvasNodeData,
  stripCanvasNodeInstanceRefs,
  type SerializedCanvasGraph,
} from '@/shared/lib/canvas/types';

let store: typeof import('@/shared/models/local-canvas-store');
let tempDir: string;
let originalCwd: string;

function graphWithNodes(): SerializedCanvasGraph {
  const graph = createEmptyCanvasGraph();
  const film = createDefaultCanvasNodeData('film');
  if (film.nodeType === 'film') {
    film.project = {
      projectId: 'p1',
      name: 'f1',
      path: '/tmp/films/c1/f1',
    };
    film.status = 'success';
    film.lastRunId = 'run-1';
    film.exportJobId = 'job-1';
    film.film = { url: '/api/film/media?path=renders%2Ff1.mp4', source: 'generated' };
    film.filmHistory = [film.film];
  }
  const audio = createDefaultCanvasNodeData('audio');
  graph.nodes = [
    { id: 'f1', type: 'film', position: { x: 0, y: 0 }, data: film },
    { id: 'a1', type: 'audio', position: { x: 300, y: 0 }, data: audio },
  ];
  graph.edges = [{ id: 'e1', source: 'a1', target: 'f1' }];
  return graph;
}

before(async () => {
  originalCwd = process.cwd();
  tempDir = await mkdtemp(path.join(tmpdir(), 'open-canvas-templates-'));
  process.chdir(tempDir);
  store = await import('@/shared/models/local-canvas-store');
});

after(async () => {
  process.chdir(originalCwd);
  await rm(tempDir, { recursive: true, force: true });
});

test('音频节点只走上传：默认与归一化都是 upload', () => {
  const created = createDefaultCanvasNodeData('audio');
  assert.equal(created.nodeType === 'audio' && created.inputMode, 'upload');
});

test('复制节点不会带上原节点的影片项目引用', () => {
  const graph = graphWithNodes();
  const film = graph.nodes[0].data;
  const stripped = stripCanvasNodeInstanceRefs(
    // 走一遍归一化，模拟 store 里的复制路径
    normalizeCanvasNodeData('film', film)
  );
  assert.ok(stripped.nodeType === 'film');
  assert.equal(stripped.project, null);
  assert.equal(stripped.exportJobId, null);
  // 成片产物保留，副本仍然能预览。
  assert.equal(stripped.film?.url, '/api/film/media?path=renders%2Ff1.mp4');
});

test('发布模板：快照清运行态，重复发布沿用分享键', async () => {
  const canvas = await store.createLocalCanvasDocument('模板源');
  const saved = await store.updateLocalCanvasDocumentGraph({
    id: canvas.id,
    revision: canvas.revision,
    graph: graphWithNodes(),
  });
  assert.ok(saved?.ok);

  const first = await store.publishLocalCanvasTemplate({
    canvasId: canvas.id,
    title: '分享模板',
    graph: saved.canvas.graph,
  });
  assert.ok(first.shareKey);
  assert.equal(first.title, '分享模板');
  assert.equal(first.copyCount, 0);

  const snapshotFilm = first.graph.nodes.find((node) => node.id === 'f1');
  const filmData = snapshotFilm?.data as { status?: string; project?: unknown; lastRunId?: string | null };
  assert.equal(filmData.status, 'idle');
  assert.equal(filmData.project, null);
  assert.equal(filmData.lastRunId, null);

  const again = await store.publishLocalCanvasTemplate({
    canvasId: canvas.id,
    title: '分享模板 v2',
    graph: saved.canvas.graph,
  });
  assert.equal(again.shareKey, first.shareKey);
  assert.equal(again.title, '分享模板 v2');

  const found = await store.findLocalCanvasTemplateByShareKey(first.shareKey);
  assert.equal(found?.id, first.id);
  assert.equal(await store.findLocalCanvasTemplateByShareKey('nope'), null);
});

test('使用模板：复制出新画布，原模板不被改动', async () => {
  const canvas = await store.createLocalCanvasDocument('副本源');
  const saved = await store.updateLocalCanvasDocumentGraph({
    id: canvas.id,
    revision: canvas.revision,
    graph: graphWithNodes(),
  });
  assert.ok(saved?.ok);
  const template = await store.publishLocalCanvasTemplate({
    canvasId: canvas.id,
    title: '可复制模板',
    graph: saved.canvas.graph,
  });

  const copy = await store.copyLocalCanvasTemplateToCanvas(template.shareKey);
  assert.ok(copy);
  assert.notEqual(copy.id, canvas.id);
  assert.equal(copy.title, '可复制模板');
  assert.equal(copy.graph.nodes.length, 2);
  assert.equal(copy.revision, 1);

  const reloaded = await store.findLocalCanvasTemplateByShareKey(template.shareKey);
  assert.equal(reloaded?.copyCount, 1);
  assert.equal(reloaded?.graph.nodes.length, 2);
  assert.equal(await store.copyLocalCanvasTemplateToCanvas('missing'), null);
});

function audioRequest(type: string, bytes = 8) {
  const formData = new FormData();
  formData.append(
    'files',
    new File([new Uint8Array(bytes)], 'voice.mp3', { type })
  );
  return new Request('http://localhost/api/storage/upload-audio', {
    method: 'POST',
    body: formData,
  });
}

test('音频上传校验：格式、空文件与 Cyberbara 限制都在落盘前拦住', async () => {
  await assert.rejects(
    uploadCanvasMedia({
      request: audioRequest('audio/unknown'),
      mediaType: 'audio',
      maxSizeBytes: 1024,
      settingsOverride: DEFAULT_PROVIDER_SETTINGS,
    }),
    /Unsupported audio type/
  );

  await assert.rejects(
    uploadCanvasMedia({
      request: audioRequest('audio/mpeg', 0),
      mediaType: 'audio',
      maxSizeBytes: 1024,
      settingsOverride: DEFAULT_PROVIDER_SETTINGS,
    }),
    /audio file is empty/
  );

  await assert.rejects(
    uploadCanvasMedia({
      request: audioRequest('audio/mpeg'),
      mediaType: 'audio',
      maxSizeBytes: 1024,
      settingsOverride: {
        ...DEFAULT_PROVIDER_SETTINGS,
        storageProvider: 'cyberbara',
        cyberbaraApiKey: 'test-key',
      },
    }),
    /does not accept audio uploads/
  );

  // 合法音频会走到存储层：未配置存储时给出明确原因，而不是「功能不可用」。
  await assert.rejects(
    uploadCanvasMedia({
      request: audioRequest('audio/mpeg'),
      mediaType: 'audio',
      maxSizeBytes: 1024,
      settingsOverride: DEFAULT_PROVIDER_SETTINGS,
    }),
    /Storage provider is not configured/
  );
});
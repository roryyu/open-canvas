import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';

import { VIDEO_PROVIDER_DEFAULTS, normalizeProviderSettings } from '@/lib/provider-settings';
import { createReplicatePrediction } from '@/lib/replicate';
import type { GenerationProviderConfig, ProviderSettings } from '@/lib/types';
import { buildCanvasNodeTaskDescriptor } from '@/shared/lib/canvas/execution';
import {
  createDefaultCanvasNodeData,
  createEmptyCanvasGraph,
  normalizeCanvasGraph,
  normalizeCanvasNodeData,
  type CanvasNodeRunRecord,
  type CanvasNodeType,
  type SerializedCanvasGraph,
} from '@/shared/lib/canvas/types';
import { getMediaDisplayUrl } from '@/shared/lib/media-url';

let store: typeof import('@/shared/models/local-canvas-store');
let runner: typeof import('@/shared/services/canvas/local-canvas-runner');
let tempDir: string;
const originalFetch = globalThis.fetch;

type FetchHandler = (
  url: string,
  init: RequestInit
) => Response | Promise<Response>;
function mockFetch(handler: FetchHandler) {
  globalThis.fetch = async (url, init) => handler(String(url), init || {});
}
function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}
function config(
  provider: GenerationProviderConfig['provider'],
  patch: Partial<GenerationProviderConfig> = {}
): GenerationProviderConfig {
  return {
    provider,
    apiKey: `test-${provider}-key`,
    baseUrl: '',
    model: 'custom-model',
    inputJson: '',
    ...patch,
  };
}
function graphFor(kind: CanvasNodeType): SerializedCanvasGraph {
  return {
    ...createEmptyCanvasGraph(),
    nodes: [
      {
        id: 'target',
        type: kind,
        position: { x: 0, y: 0 },
        data: {
          ...createDefaultCanvasNodeData(kind),
          prompt: '请生成测试内容',
        },
      },
    ],
  };
}
function addReference(
  graph: SerializedCanvasGraph,
  kind: 'image' | 'text' | 'audio' | 'video',
  id: string,
  value: string,
  targetHandle?: string
) {
  const data = createDefaultCanvasNodeData(kind);
  if (data.nodeType === 'image')
    data.image = { url: value, source: 'uploaded' };
  if (data.nodeType === 'audio')
    data.audio = { url: value, source: 'uploaded' };
  if (data.nodeType === 'video')
    data.video = { url: value, source: 'uploaded' };
  if (data.nodeType === 'text') data.plainText = value;
  graph.nodes.push({ id, type: kind, position: { x: 0, y: 0 }, data });
  graph.edges.push({
    id: `edge-${id}`,
    source: id,
    target: 'target',
    targetHandle,
  });
}
async function seed(graph: SerializedCanvasGraph) {
  const canvas = await store.createLocalCanvasDocument('BYOK 测试');
  const result = await store.updateLocalCanvasDocumentGraph({
    id: canvas.id,
    revision: canvas.revision,
    graph,
  });
  assert.ok(result?.ok);
  return result.canvas;
}
async function execute(
  graph: SerializedCanvasGraph,
  settings: ProviderSettings
) {
  const canvas = await seed(graph);
  return runner.executeLocalCanvasNode({
    canvasId: canvas.id,
    nodeId: 'target',
    revision: canvas.revision,
    triggerType: 'manual',
    settings,
  });
}
async function query(run: CanvasNodeRunRecord, settings: ProviderSettings) {
  return runner.queryLocalCanvasNodeRun({
    canvasId: run.canvasId,
    runId: run.id,
    settings,
  });
}

before(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), 'open-canvas-byok-'));
  const cwd = process.cwd();
  try {
    // store 在模块加载时固定 DATA_DIR；隔离测试数据，不触碰用户画布。
    process.chdir(tempDir);
    store = await import('@/shared/models/local-canvas-store');
    runner = await import('@/shared/services/canvas/local-canvas-runner');
  } finally {
    process.chdir(cwd);
  }
});
beforeEach(() =>
  mockFetch(() => {
    throw new Error('测试禁止未模拟的网络请求');
  })
);
afterEach(() => {
  globalThis.fetch = originalFetch;
});
after(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

for (const provider of ['openai-compatible', 'openrouter'] as const) {
  test(`${provider} 主执行器不依赖 Cyberbara Key，携带上下文和图片`, async () => {
    const settings = normalizeProviderSettings({
      text: config(provider, {
        baseUrl: 'https://text.example/v1/',
        model: 'arbitrary/text-model',
        inputJson: JSON.stringify({
          temperature: 0.4,
          stream: true,
          model: 'must-not-override',
        }),
      }),
    });
    const graph = graphFor('text');
    addReference(graph, 'text', 'context', '唯一上游上下文');
    addReference(graph, 'image', 'reference', 'https://media.example/ref.png');
    let calls = 0;
    mockFetch((url, init) => {
      calls++;
      assert.equal(url, 'https://text.example/v1/chat/completions');
      assert.equal(
        new Headers(init.headers).get('Authorization'),
        `Bearer ${settings.text.apiKey}`
      );
      assert.equal(init.redirect, 'error');
      const body = JSON.parse(String(init.body));
      assert.equal(body.model, settings.text.model);
      assert.equal(body.temperature, 0.4);
      assert.equal(body.stream, false);
      assert.equal(
        body.messages[1].content[0].text.match(/唯一上游上下文/g).length,
        1
      );
      assert.equal(
        body.messages[1].content[1].image_url.url,
        'https://media.example/ref.png'
      );
      return json({
        choices: [
          { message: { content: [{ type: 'text', text: '生成结果' }] } },
        ],
      });
    });
    const result = await execute(graph, settings);
    assert.equal(calls, 1);
    assert.equal(result.run.provider, provider);
    assert.equal(result.run.model, settings.text.model);
    assert.equal(result.nodePatch.plainText, '生成结果');
    assert.equal(result.run.status, 'success');
    assert.ok(!JSON.stringify(result.run).includes(settings.text.apiKey));
    await query(result.run, normalizeProviderSettings(null));
    assert.equal(calls, 1, '终态读取不应再查询提供方或要求 Key');
  });
}

test('纯文本 OpenAI 请求使用字符串 content', async () => {
  mockFetch((_url, init) => {
    const body = JSON.parse(String(init.body));
    assert.equal(typeof body.messages[1].content, 'string');
    return json({ choices: [{ message: { content: 'ok' } }] });
  });
  await execute(
    graphFor('text'),
    normalizeProviderSettings({ text: config('openai-compatible') })
  );
});

for (const output of [
  { url: 'https://media.example/output.png' },
  { b64_json: 'dGVzdA==' },
]) {
  test(`OpenAI Images ${'url' in output ? 'URL' : 'Base64'} 结果可落库并重新读取`, async () => {
    const settings = normalizeProviderSettings({
      image: config('openai-compatible', {
        model: 'custom-image',
        inputJson: '{"size":"1024x1024"}',
      }),
    });
    mockFetch((url, init) => {
      assert.equal(url, 'https://api.openai.com/v1/images/generations');
      const body = JSON.parse(String(init.body));
      assert.equal(body.model, 'custom-image');
      assert.equal(body.size, '1024x1024');
      assert.ok(!('resolution' in body));
      return json({ data: [output] });
    });
    const result = await execute(graphFor('image'), settings);
    assert.equal(result.run.status, 'success');
    const expected = output.url || 'data:image/png;base64,dGVzdA==';
    assert.equal(result.nodePatch.image?.url, expected);
    const canvas = await store.findLocalCanvasDocumentById(result.run.canvasId);
    assert.ok(canvas);
    const graph = normalizeCanvasGraph(
      JSON.parse(JSON.stringify(canvas.graph))
    );
    const node = normalizeCanvasNodeData(
      graph.nodes[0].type,
      graph.nodes[0].data
    );
    assert.equal(node.nodeType, 'image');
    if (node.nodeType === 'image') assert.equal(node.image?.url, expected);
    if (expected.startsWith('data:'))
      assert.equal(getMediaDisplayUrl(expected), expected);
  });
}

test('参考图走 Images edits，多图使用 multipart 且下载不携带 Key', async () => {
  const graph = graphFor('image');
  addReference(
    graph,
    'image',
    'ref1',
    'https://media.example/1.png',
    'style-reference'
  );
  addReference(graph, 'image', 'ref2', 'data:image/png;base64,dGVzdA==');
  let downloads = 0;
  mockFetch((url, init) => {
    if (!url.includes('/images/edits')) {
      downloads++;
      assert.equal(new Headers(init.headers).get('Authorization'), null);
      return new Response(new Blob(['test'], { type: 'image/png' }));
    }
    assert.equal(url, 'https://api.openai.com/v1/images/edits');
    assert.ok(init.body instanceof FormData);
    assert.equal(init.body.getAll('image[]').length, 2);
    assert.equal(init.body.get('model'), 'custom-image');
    assert.equal(new Headers(init.headers).get('Content-Type'), null);
    return json({ data: [{ url: 'https://media.example/edited.png' }] });
  });
  const result = await execute(
    graph,
    normalizeProviderSettings({
      image: config('openai-compatible', { model: 'custom-image' }),
    })
  );
  assert.equal(downloads, 2);
  assert.equal(result.run.status, 'success');
});

test('Replicate 支持模型 slug 和带版本模型的不同端点', async () => {
  for (const version of ['', ':abc123']) {
    mockFetch((url, init) => {
      assert.equal(
        url,
        `https://replicate.example/v1/${version ? 'predictions' : 'models/owner/model/predictions'}`
      );
      const body = JSON.parse(String(init.body));
      assert.equal(body.version, version ? 'abc123' : undefined);
      assert.equal(body.input.prompt, '测试');
      assert.ok(!('model' in body));
      return json({ id: 'prediction', status: 'starting' });
    });
    await createReplicatePrediction({
      apiToken: 'test-key',
      baseUrl: 'https://replicate.example/v1/',
      model: `owner/model${version}`,
      prompt: '测试',
      inputJson: '{}',
    });
  }
});

for (const kind of ['image', 'video'] as const) {
  test(`Replicate ${kind} 主执行器支持自定义模型、查询和终态输出`, async () => {
    const settings = normalizeProviderSettings({
      [kind]: config('replicate', {
        model: 'owner/unknown-model',
        apiKey: `test-${kind}-account`,
      }),
    });
    mockFetch((url, init) => {
      assert.equal(
        new Headers(init.headers).get('Authorization'),
        `Token test-${kind}-account`
      );
      if (init.method === 'POST')
        return json({ id: 'pred/id', status: 'starting' });
      assert.equal(url, 'https://api.replicate.com/v1/predictions/pred%2Fid');
      return json({
        id: 'pred/id',
        status: 'succeeded',
        output: ['https://media.example/generated'],
      });
    });
    const result = await execute(graphFor(kind), settings);
    assert.equal(result.run.status, 'running');
    assert.equal(result.run.provider, 'replicate');
    const completed = await query(result.run, settings);
    assert.equal(completed.run?.status, 'success');
    assert.equal(
      completed.nodePatch?.[kind]?.url,
      'https://media.example/generated'
    );
  });
}

test('多参考媒体必须显式映射，参数递归展开且不附带 Cyberbara 参数', async () => {
  const graph = graphFor('video');
  addReference(graph, 'image', 'ref1', 'https://media.example/1.png');
  addReference(graph, 'image', 'ref2', 'https://media.example/2.png');
  addReference(graph, 'audio', 'audio', 'https://media.example/a.mp3');
  const settings = normalizeProviderSettings({
    video: config('replicate', {
      model: 'owner/video',
      inputJson: '{"references":{"images":"$images"},"audio":"$audio"}',
    }),
  });
  mockFetch((_url, init) => {
    const input = JSON.parse(String(init.body)).input;
    assert.deepEqual(input.references.images, [
      'https://media.example/1.png',
      'https://media.example/2.png',
    ]);
    assert.equal(input.audio, 'https://media.example/a.mp3');
    assert.ok(!('image' in input));
    assert.ok(!('duration' in input));
    return json({ id: 'mapped', status: 'starting' });
  });
  await execute(graph, settings);
  settings.video.inputJson = '{}';
  await assert.rejects(execute(graph, settings), /多参考媒体/);
});

test('媒体占位符必须是完整值，多音频不能只发送第一段', async () => {
  const graph = graphFor('video');
  addReference(graph, 'audio', 'audio1', 'https://media.example/1.mp3');
  addReference(graph, 'audio', 'audio2', 'https://media.example/2.mp3');
  for (const inputJson of [
    '{"audio":"$audio"}',
    '{"description":"use $audios here"}',
  ]) {
    const settings = normalizeProviderSettings({
      video: config('replicate', { model: 'owner/video', inputJson }),
    });
    await assert.rejects(execute(graph, settings), /多参考媒体/);
  }
});

test('更改 provider、Base URL 或 Key 时不向错误账号查询，其他类型配置不参与回退', async () => {
  const settings = normalizeProviderSettings({
    image: config('replicate', {
      model: 'owner/image',
      baseUrl: 'https://image.example/v1',
    }),
    video: config('replicate', {
      model: 'owner/video',
      baseUrl: 'https://image.example/v1',
      apiKey: 'test-other-account',
    }),
  });
  mockFetch(() => json({ id: 'original', status: 'starting' }));
  const { run } = await execute(graphFor('image'), settings);
  mockFetch(() => {
    assert.fail('凭据不匹配时不允许发送查询');
  });
  for (const patch of [
    { provider: 'openai-compatible' as const },
    { baseUrl: 'https://changed.example/v1' },
    { apiKey: 'test-other-account' },
    { apiKey: '' },
  ]) {
    await assert.rejects(
      query(run, { ...settings, image: { ...settings.image, ...patch } }),
      /原提供方/
    );
  }
  assert.equal(
    (await store.findLocalCanvasRun({ canvasId: run.canvasId, runId: run.id }))
      ?.status,
    'running'
  );
});

test('更换所选 provider 后，可用原共享凭据查询原任务', async () => {
  const settings = normalizeProviderSettings({
    image: config('replicate', { model: 'owner/image' }),
  });
  mockFetch(() => json({ id: 'original', status: 'starting' }));
  const { run } = await execute(graphFor('image'), settings);
  mockFetch((url, init) => {
    assert.equal(url, 'https://api.replicate.com/v1/predictions/original');
    assert.equal(
      new Headers(init.headers).get('Authorization'),
      `Token ${settings.image.apiKey}`
    );
    return json({
      id: 'original',
      status: 'succeeded',
      output: 'https://media.example/result.png',
    });
  });
  const result = await query(run, {
    ...settings,
    replicateApiToken: settings.image.apiKey,
    image: config('openai-compatible'),
  });
  assert.equal(result.run?.status, 'success');
});

for (const status of ['failed', 'canceled', 'succeeded']) {
  test(`Replicate 查询 ${status} 且无输出时写入失败终态`, async () => {
    const settings = normalizeProviderSettings({
      video: config('replicate', { model: 'owner/video' }),
    });
    mockFetch(() => json({ id: 'pending', status: 'starting' }));
    const { run } = await execute(graphFor('video'), settings);
    mockFetch(() =>
      json({ id: 'pending', status, error: `error ${settings.video.apiKey}` })
    );
    const result = await query(run, settings);
    assert.equal(result.run?.status, 'failed');
    assert.equal(result.nodePatch?.status, 'error');
    assert.ok(result.run?.finishedAt);
    assert.ok(!JSON.stringify(result).includes(settings.video.apiKey));
  });
}

test('查询网络错误不丢失任务，恢复连接后可继续查询', async () => {
  const settings = normalizeProviderSettings({
    video: config('replicate', { model: 'owner/video' }),
  });
  mockFetch(() => json({ id: 'pending', status: 'starting' }));
  const { run } = await execute(graphFor('video'), settings);
  mockFetch(() => {
    throw new Error('network unavailable');
  });
  await assert.rejects(query(run, settings), /network unavailable/);
  assert.equal(
    (await store.findLocalCanvasRun({ canvasId: run.canvasId, runId: run.id }))
      ?.status,
    'running'
  );
  mockFetch(() => json({ id: 'pending', status: 'processing' }));
  assert.equal((await query(run, settings)).run?.status, 'running');
});

test('创建失败会保存失败记录、更新节点并脱敏错误', async () => {
  const settings = normalizeProviderSettings({
    text: config('openai-compatible', {
      apiKey: 'test-secret-not-for-storage',
    }),
  });
  const canvas = await seed(graphFor('text'));
  mockFetch(() =>
    json({ error: { message: `invalid key ${settings.text.apiKey}` } }, 401)
  );
  await assert.rejects(
    runner.executeLocalCanvasNode({
      canvasId: canvas.id,
      nodeId: 'target',
      revision: canvas.revision,
      triggerType: 'manual',
      settings,
    }),
    /\[REDACTED\]/
  );
  const updated = await store.findLocalCanvasDocumentById(canvas.id);
  assert.equal(updated?.graph.nodes[0].data?.status, 'error');
  const dbText = await readFile(
    path.join(tempDir, 'data/open-canvas-db.json'),
    'utf8'
  );
  assert.ok(!dbText.includes(settings.text.apiKey));
  const db = JSON.parse(dbText) as { runs: CanvasNodeRunRecord[] };
  assert.equal(
    db.runs.find((run) => run.canvasId === canvas.id)?.status,
    'failed'
  );
});

test('缺模型或缺 Key 在创建运行记录前拒绝，不发送请求', async () => {
  const graph = graphFor('image');
  const emptyModel = config('openai-compatible', { model: '' });
  const descriptor = buildCanvasNodeTaskDescriptor(graph, 'target', emptyModel);
  assert.ok('code' in descriptor && descriptor.code === 'invalid_model');
  await assert.rejects(
    execute(graph, normalizeProviderSettings({ image: emptyModel })),
    /模型 ID/
  );
  await assert.rejects(
    execute(
      graph,
      normalizeProviderSettings({
        image: config('openai-compatible', { apiKey: '' }),
      })
    ),
    /API Key/
  );
});

for (const provider of ['ark', 'minimax'] as const) {
  const defaults = VIDEO_PROVIDER_DEFAULTS[provider];
  const createPath = provider === 'ark' ? '/contents/generations/tasks' : '/video_generation';
  const queryPath = provider === 'ark' ? '/contents/generations/tasks' : '/query/video_generation';
  const created = () => provider === 'ark' ? { id: 'video/id' } : { task_id: 'video/id' };
  const queried = (status: string, output = 'https://media.example/video.mp4') => {
    const task = { id: 'video/id', status, content: provider === 'ark' ? { video_url: output } : { url: output } };
    return provider === 'ark' ? task : { task };
  };
  const settingsFor = (inputJson = '') => normalizeProviderSettings({
    video: config(provider, { model: defaults.models[0].id, inputJson }),
  });

  for (const model of defaults.models) {
    test(`${model.label} 主执行器提交、轮询、落库使用各自协议`, async () => {
      const settings = settingsFor();
      settings.video.model = model.id;
      const graph = graphFor('video');
      addReference(graph, 'text', 'context', '上游分镜');
      let calls = 0;
      mockFetch((url, init) => {
        calls++;
        assert.equal(new Headers(init.headers).get('Authorization'), `Bearer ${settings.video.apiKey}`);
        assert.equal(init.redirect, 'error');
        assert.equal(init.cache, 'no-store');
        if (init.method === 'POST') {
          assert.equal(url, defaults.baseUrl + createPath);
          const body = JSON.parse(String(init.body));
          assert.equal(body.model, model.id);
          assert.equal(body.duration, 5);
          assert.equal(body.resolution, provider === 'ark' ? '720p' : '768P');
          assert.equal(body.ratio, '16:9');
          assert.match(body.content[0].text, /上游分镜/);
          assert.equal(body.content.length, 1);
          assert.ok(!('prompt' in body));
          return json(created());
        }
        assert.equal(url, `${defaults.baseUrl}${queryPath}/video%2Fid`);
        return json(queried(calls === 2 ? 'running' : 'succeeded'));
      });
      const { run } = await execute(graph, settings);
      assert.equal(run.status, 'running');
      assert.equal(run.provider, provider);
      assert.equal(run.model, model.id);
      assert.equal((await query(run, settings)).run?.status, 'running');
      settings.video.model = 'model-changed-after-submit';
      const result = await query(run, settings);
      assert.equal(result.run?.status, 'success');
      assert.equal(result.nodePatch?.video?.url, 'https://media.example/video.mp4');
      assert.ok(!JSON.stringify(result).includes(settings.video.apiKey));
      const canvas = await store.findLocalCanvasDocumentById(run.canvasId);
      assert.equal(normalizeCanvasNodeData('video', canvas?.graph.nodes[0].data).status, 'success');
      await query(run, normalizeProviderSettings(null));
      assert.equal(calls, 3);
    });
  }

  test(`${provider} 多模态参考完整保留，参数不能替换模型或画布内容`, async () => {
    const graph = graphFor('video');
    addReference(graph, 'image', 'i1', 'https://media.example/1.png');
    addReference(graph, 'image', 'i2', 'https://media.example/2.png');
    addReference(graph, 'video', 'v1', 'https://media.example/ref.mp4');
    addReference(graph, 'audio', 'a1', 'https://media.example/ref.mp3');
    const settings = settingsFor(JSON.stringify({
      duration: 10, resolution: provider === 'ark' ? '1080p' : '2K', ratio: '9:16',
      generate_audio: false, model: 'wrong', prompt: 'wrong', content: [],
    }));
    settings.video.baseUrl = 'https://gateway.example/custom/api/';
    mockFetch((url, init) => {
      assert.equal(url, `https://gateway.example/custom/api${createPath}`);
      const body = JSON.parse(String(init.body));
      assert.equal(body.model, settings.video.model);
      assert.equal(body.duration, 10);
      assert.equal(body.resolution, provider === 'ark' ? '1080p' : '2K');
      assert.equal(body.ratio, '9:16');
      assert.equal(body.generate_audio, false);
      assert.deepEqual(body.content.slice(1), [
        { type: 'image_url', image_url: { url: 'https://media.example/1.png' }, role: 'reference_image' },
        { type: 'image_url', image_url: { url: 'https://media.example/2.png' }, role: 'reference_image' },
        { type: 'video_url', video_url: { url: 'https://media.example/ref.mp4' }, role: 'reference_video' },
        { type: 'audio_url', audio_url: { url: 'https://media.example/ref.mp3' }, role: 'reference_audio' },
      ]);
      return json(created());
    });
    await execute(graph, settings);
  });

  test(`${provider} 首帧、首尾帧和显式参考模式区分角色并校验输入`, async () => {
    for (const mode of ['auto', 'first_frame', 'first_last_frames', 'omni_reference']) {
      const graph = graphFor('video');
      addReference(graph, 'image', 'first', 'https://media.example/first.png');
      if (mode === 'first_last_frames') addReference(graph, 'image', 'last', 'https://media.example/last.png');
      mockFetch((_url, init) => {
        const body = JSON.parse(String(init.body));
        const roles = mode === 'first_last_frames' ? ['first_frame', 'last_frame'] : [mode === 'omni_reference' ? 'reference_image' : 'first_frame'];
        assert.deepEqual(body.content.slice(1).map((item: { role: string }) => item.role), roles);
        assert.equal(body.ratio, mode === 'omni_reference' ? '16:9' : 'adaptive');
        assert.ok(!('reference_mode' in body));
        return json(created());
      });
      await execute(graph, settingsFor(JSON.stringify({ reference_mode: mode })));
    }
    mockFetch(() => assert.fail('错误输入不应发送到提供方'));
    await assert.rejects(execute(graphFor('video'), settingsFor('{"reference_mode":"first_last_frames"}')), /恰好两张/);
    const mixed = graphFor('video');
    addReference(mixed, 'image', 'first', 'https://media.example/first.png');
    addReference(mixed, 'audio', 'audio', 'https://media.example/a.mp3');
    await assert.rejects(execute(mixed, settingsFor('{"reference_mode":"first_frame"}')), /不能同时/);
    await assert.rejects(execute(mixed, settingsFor('{"reference_mode":"invalid"}')), /reference_mode/);
  });

  test(`${provider} 查询绑定原 Key 和地址，不受新模型配置影响`, async () => {
    const settings = settingsFor();
    mockFetch(() => json(created()));
    const { run } = await execute(graphFor('video'), settings);
    mockFetch(() => assert.fail('不能向不同凭据或地址发送任务'));
    for (const patch of [{ provider: 'replicate' as const }, { baseUrl: 'https://other.example/api' }, { apiKey: 'other-key' }]) {
      await assert.rejects(query(run, { ...settings, video: { ...settings.video, ...patch } }), /原提供方/);
    }
    assert.equal((await store.findLocalCanvasRun({ canvasId: run.canvasId, runId: run.id }))?.status, 'running');
  });

  for (const status of ['failed', 'cancelled', 'expired', 'succeeded']) {
    test(`${provider} ${status} 无产物时保存失败终态`, async () => {
      const settings = settingsFor();
      mockFetch(() => json(created()));
      const { run } = await execute(graphFor('video'), settings);
      mockFetch(() => json(queried(status, '')));
      const result = await query(run, settings);
      assert.equal(result.run?.status, 'failed');
      assert.equal(result.nodePatch?.status, 'error');
    });
  }

  test(`${provider} 异常响应或鉴权失败保留任务，恢复后可继续查询`, async () => {
    const settings = settingsFor();
    mockFetch(() => json(created()));
    const { run } = await execute(graphFor('video'), settings);
    for (const response of [
      new Response('not json'),
      json({}),
      json(queried('unknown')),
      json({ error: { message: `invalid ${settings.video.apiKey}` } }, 401),
      json({ error: { message: 'gateway rejected' } }),
    ]) {
      mockFetch(() => response);
      await assert.rejects(query(run, settings), (error: Error) => !error.message.includes(settings.video.apiKey));
      assert.equal((await store.findLocalCanvasRun({ canvasId: run.canvasId, runId: run.id }))?.status, 'running');
    }
    mockFetch(() => json(queried('succeeded')));
    assert.equal((await query(run, settings)).run?.status, 'success');
  });

  test(`${provider} 缺任务 ID 或无效产物不产生伪成功`, async () => {
    const settings = settingsFor();
    mockFetch(() => json({}));
    await assert.rejects(execute(graphFor('video'), settings), /任务 ID/);
    mockFetch(() => json(created()));
    const { run } = await execute(graphFor('video'), settings);
    mockFetch(() => json(queried('succeeded', 'javascript:alert(1)')));
    assert.equal((await query(run, settings)).run?.status, 'failed');
  });
}

test('MiniMax H3 兼容 flat 查询结构', async () => {
  const settings = normalizeProviderSettings({ video: config('minimax', { model: 'MiniMax-H3' }) });
  mockFetch(() => json({ task_id: 'flat-task' }));
  const { run } = await execute(graphFor('video'), settings);
  mockFetch(() => json({ id: 'flat-task', status: 'succeeded', content: { url: 'https://media.example/flat.mp4' } }));
  assert.equal((await query(run, settings)).run?.status, 'success');
});

test('旧 Cyberbara 共享配置仍可生成，历史任务不会误用语言端点', async () => {
  const settings = normalizeProviderSettings({
    cyberbaraApiKey: 'test-legacy',
    cyberbaraBaseUrl: 'https://legacy.example',
  });
  mockFetch((url) => {
    assert.equal(url, 'https://legacy.example/api/v1/images/generations');
    return json({ data: { task_id: 'legacy-task', status: 'pending' } });
  });
  const { run } = await execute(graphFor('image'), settings);
  const legacyRun = await store.createLocalCanvasRun({
    ...run,
    requestPayload: null,
  });
  settings.image = config('cyberbara', {
    baseUrl: 'https://other.example',
    apiKey: 'test-other-account',
  });
  mockFetch((url, init) => {
    assert.equal(url, 'https://legacy.example/api/v1/tasks/legacy-task');
    assert.equal(
      new Headers(init.headers).get('Authorization'),
      'Bearer test-legacy'
    );
    return json({
      data: {
        task: {
          id: 'legacy-task',
          status: 'success',
          media_type: 'image',
          output: { images: ['https://media.example/legacy.png'] },
        },
      },
    });
  });
  assert.equal((await query(legacyRun, settings)).run?.status, 'success');
});

const ssyDefaults = VIDEO_PROVIDER_DEFAULTS.shengsuanyun;
function ssyCreated(id = 'req/id') {
  return { code: 'success', message: '', data: { request_id: id, task_id: '', action: '', status: 'SUBMITTING', fail_reason: '', progress: '0%', cost: 0, data: null } };
}
function ssyQueried(status: string, output = 'https://media.example/video.mp4', id = 'req/id') {
  return { code: 'success', message: '', data: { request_id: id, task_id: 'task-1', action: 'VIDEO_GENERATION', status, fail_reason: '', progress: '100%', cost: 1, data: output ? { video_urls: [output] } : {} } };
}
const ssySettings = (inputJson = '') =>
  normalizeProviderSettings({ video: config('shengsuanyun', { model: 'minimax/minimax-h3', inputJson }) });

for (const model of ssyDefaults.models) {
  test(`胜算云 ${model.id} 主执行器提交、轮询、落库使用统一任务协议`, async () => {
    const settings = normalizeProviderSettings({ video: config('shengsuanyun', { model: model.id }) });
    const graph = graphFor('video');
    addReference(graph, 'text', 'context', '上游分镜');
    let calls = 0;
    mockFetch((url, init) => {
      calls++;
      assert.equal(new Headers(init.headers).get('Authorization'), `Bearer ${settings.video.apiKey}`);
      assert.equal(init.redirect, 'error');
      assert.equal(init.cache, 'no-store');
      if (init.method === 'POST') {
        assert.equal(url, ssyDefaults.baseUrl + '/tasks/generations');
        const body = JSON.parse(String(init.body));
        assert.equal(body.model, model.id);
        assert.equal(body.duration, 5);
        assert.equal(body.resolution, model.id.startsWith('minimax') ? '768P' : '720p');
        assert.equal(body.ratio, '16:9');
        // generate_audio 只下发给接受它的端点；MiniMax 等收到会 400。
        if (/seedance|bytedance|doubao/i.test(model.id)) {
          assert.equal(body.generate_audio, false);
        } else {
          assert.ok(!('generate_audio' in body));
        }
        assert.match(body.content[0].text, /上游分镜/);
        assert.equal(body.content.length, 1);
        assert.ok(!('prompt' in body));
        assert.ok(!('response_format' in body));
        return json(ssyCreated());
      }
      assert.equal(url, `${ssyDefaults.baseUrl}/tasks/generations/req%2Fid`);
      return json(ssyQueried(calls === 2 ? 'IN_PROGRESS' : 'COMPLETED'));
    });
    const { run } = await execute(graph, settings);
    assert.equal(run.status, 'running');
    assert.equal(run.provider, 'shengsuanyun');
    assert.equal(run.model, model.id);
    assert.equal((await query(run, settings)).run?.status, 'running');
    settings.video.model = 'model-changed-after-submit';
    const result = await query(run, settings);
    assert.equal(result.run?.status, 'success');
    assert.equal(result.nodePatch?.video?.url, 'https://media.example/video.mp4');
    assert.ok(!JSON.stringify(result).includes(settings.video.apiKey));
    const canvas = await store.findLocalCanvasDocumentById(run.canvasId);
    assert.equal(normalizeCanvasNodeData('video', canvas?.graph.nodes[0].data).status, 'success');
    await query(run, normalizeProviderSettings(null));
    assert.equal(calls, 3);
  });
}

test('胜算云 多模态参考完整保留，参数不能替换模型或画布内容', async () => {
  const settings = ssySettings(JSON.stringify({
    duration: 10, resolution: '1080p', ratio: '9:16', generate_audio: true,
    model: 'wrong', prompt: 'wrong', content: [],
  }));
  settings.video.baseUrl = 'https://gateway.example/custom/api/';
  const graph = graphFor('video');
  addReference(graph, 'image', 'i1', 'https://media.example/1.png');
  addReference(graph, 'image', 'i2', 'https://media.example/2.png');
  addReference(graph, 'video', 'v1', 'https://media.example/ref.mp4');
  addReference(graph, 'audio', 'a1', 'https://media.example/ref.mp3');
  mockFetch((url, init) => {
    assert.equal(url, 'https://gateway.example/custom/api/tasks/generations');
    const body = JSON.parse(String(init.body));
    assert.equal(body.model, settings.video.model);
    assert.equal(body.duration, 10);
    assert.equal(body.resolution, '1080p');
    assert.equal(body.ratio, '9:16');
    assert.equal(body.generate_audio, true);
    assert.deepEqual(body.content.slice(1), [
      { type: 'image_url', image_url: { url: 'https://media.example/1.png' }, role: 'reference_image' },
      { type: 'image_url', image_url: { url: 'https://media.example/2.png' }, role: 'reference_image' },
      { type: 'video_url', video_url: { url: 'https://media.example/ref.mp4' }, role: 'reference_video' },
      { type: 'audio_url', audio_url: { url: 'https://media.example/ref.mp3' }, role: 'reference_audio' },
    ]);
    return json(ssyCreated());
  });
  await execute(graph, settings);
});

test('胜算云 首帧模式角色与自适应比例', async () => {
  const graph = graphFor('video');
  addReference(graph, 'image', 'first', 'https://media.example/first.png');
  mockFetch((_url, init) => {
    const body = JSON.parse(String(init.body));
    assert.deepEqual(body.content.slice(1).map((item: { role: string }) => item.role), ['first_frame']);
    assert.equal(body.ratio, 'adaptive');
    assert.ok(!('reference_mode' in body));
    return json(ssyCreated());
  });
  await execute(graph, ssySettings('{"reference_mode":"first_frame"}'));
});

test('胜算云 查询绑定原 Key 和地址，不受新配置影响', async () => {
  const settings = ssySettings();
  mockFetch(() => json(ssyCreated()));
  const { run } = await execute(graphFor('video'), settings);
  mockFetch(() => assert.fail('不能向不同凭据或地址发送任务'));
  for (const patch of [{ provider: 'replicate' as const }, { baseUrl: 'https://other.example/api' }, { apiKey: 'other-key' }]) {
    await assert.rejects(query(run, { ...settings, video: { ...settings.video, ...patch } }), /原提供方/);
  }
  assert.equal((await store.findLocalCanvasRun({ canvasId: run.canvasId, runId: run.id }))?.status, 'running');
});

for (const status of ['FAILURE', 'CANCELED', 'EXPIRED']) {
  test(`胜算云 ${status} 无产物时保存失败终态`, async () => {
    const settings = ssySettings();
    mockFetch(() => json(ssyCreated()));
    const { run } = await execute(graphFor('video'), settings);
    mockFetch(() => json(ssyQueried(status, '')));
    const result = await query(run, settings);
    assert.equal(result.run?.status, 'failed');
    assert.equal(result.nodePatch?.status, 'error');
  });
}

test('胜算云 COMPLETED 无产物保存失败终态', async () => {
  const settings = ssySettings();
  mockFetch(() => json(ssyCreated()));
  const { run } = await execute(graphFor('video'), settings);
  mockFetch(() => json(ssyQueried('COMPLETED', '')));
  assert.equal((await query(run, settings)).run?.status, 'failed');
});

test('胜算云 异常响应或鉴权失败保留任务，恢复后可继续查询', async () => {
  const settings = ssySettings();
  mockFetch(() => json(ssyCreated()));
  const { run } = await execute(graphFor('video'), settings);
  for (const response of [
    new Response('not json'),
    json({}),
    json(ssyQueried('WEIRD_STATUS')),
    json({ code: 'error', message: `invalid ${settings.video.apiKey}` }),
    json({ error: { message: `invalid ${settings.video.apiKey}` } }, 401),
  ]) {
    mockFetch(() => response);
    await assert.rejects(query(run, settings), (error: Error) => !error.message.includes(settings.video.apiKey));
    assert.equal((await store.findLocalCanvasRun({ canvasId: run.canvasId, runId: run.id }))?.status, 'running');
  }
  mockFetch(() => json(ssyQueried('COMPLETED')));
  assert.equal((await query(run, settings)).run?.status, 'success');
});

test('胜算云 缺任务 ID 或无效产物不产生伪成功', async () => {
  const settings = ssySettings();
  mockFetch(() => json({ code: 'success', data: {} }));
  await assert.rejects(execute(graphFor('video'), settings), /任务 ID/);
  mockFetch(() => json(ssyCreated()));
  const { run } = await execute(graphFor('video'), settings);
  mockFetch(() => json(ssyQueried('COMPLETED', 'javascript:alert(1)')));
  assert.equal((await query(run, settings)).run?.status, 'failed');
});

test('胜算云 图像走统一任务协议：prompt 顶层、参数透传、产物取 url', async () => {
  const settings = normalizeProviderSettings({
    image: config('shengsuanyun', {
      model: 'ali/qwen-image-plus',
      inputJson: JSON.stringify({ size: '1664*928', model: 'wrong', prompt: 'wrong' }),
    }),
  });
  mockFetch((url, init) => {
    if (init.method === 'POST') {
      assert.equal(url, ssyDefaults.baseUrl + '/tasks/generations');
      const body = JSON.parse(String(init.body));
      assert.equal(body.model, 'ali/qwen-image-plus');
      assert.match(body.prompt, /请生成测试内容/);
      assert.equal(body.n, 1);
      assert.equal(body.size, '1664*928');
      assert.ok(!('content' in body));
      assert.ok(!('response_format' in body));
      return json(ssyCreated());
    }
    assert.equal(url, `${ssyDefaults.baseUrl}/tasks/generations/req%2Fid`);
    return json({ code: 'success', message: '', data: { request_id: 'req/id', task_id: 't', status: 'COMPLETED', fail_reason: '', data: { url: ['https://media.example/out.png'] } } });
  });
  const { run } = await execute(graphFor('image'), settings);
  assert.equal(run.status, 'running');
  assert.equal(run.provider, 'shengsuanyun');
  const result = await query(run, settings);
  assert.equal(result.run?.status, 'success');
  assert.equal(result.nodePatch?.image?.url, 'https://media.example/out.png');
});

test('胜算云视频：MiniMax 端点不下发 generate_audio（上游会 400）', async () => {
  const settings = normalizeProviderSettings({
    video: config('shengsuanyun', { model: 'minimax/minimax-h3' }),
  });
  mockFetch((url, init) => {
    if (init.method === 'POST') {
      const body = JSON.parse(String(init.body));
      assert.ok(!('generate_audio' in body), 'MiniMax 端点不接受 generate_audio');
      assert.equal(body.resolution, '768P');
      return json(ssyCreated());
    }
    return json({ code: 'success', data: { request_id: 'req/id', status: 'RUNNING' } });
  });
  const { run } = await execute(graphFor('video'), settings);
  assert.equal(run.status, 'running');
});

test('胜算云视频：Seedance 系仍默认 generate_audio=false，且可被 JSON 覆盖', async () => {
  const settings = normalizeProviderSettings({
    video: config('shengsuanyun', {
      model: 'bytedance/doubao-seedance-2-5-flash',
      inputJson: JSON.stringify({ generate_audio: true }),
    }),
  });
  mockFetch((url, init) => {
    if (init.method === 'POST') {
      const body = JSON.parse(String(init.body));
      assert.equal(body.generate_audio, true);
      return json(ssyCreated());
    }
    return json({ code: 'success', data: { request_id: 'req/id', status: 'RUNNING' } });
  });
  const { run } = await execute(graphFor('video'), settings);
  assert.equal(run.status, 'running');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildCanvasFilmTaskDescriptor } from '@/shared/lib/canvas/film-execution';
import {
  createDefaultCanvasNodeData,
  createEmptyCanvasGraph,
  type SerializedCanvasGraph,
} from '@/shared/lib/canvas/types';
import { filmAssetPath } from '@/shared/lib/film/material';
import {
  buildMaterialInsertOps,
  filmClipIdFor,
  filmClipLength,
  mapStudioFilm,
} from '@/shared/lib/film/timeline';
import type { FilmMaterial } from '@/shared/lib/film/types';

function material(
  nodeId: string,
  kind: FilmMaterial['kind'],
  durationSec: number | null = null
): FilmMaterial {
  const url =
    kind === 'image'
      ? 'https://cdn.test/a.png'
      : kind === 'video'
        ? 'https://cdn.test/a.mp4'
        : 'https://cdn.test/a.mp3';
  return {
    nodeId,
    kind,
    url,
    assetPath: filmAssetPath({ nodeId, kind, url }),
    title: nodeId,
    durationSec,
  };
}

test('mapStudioFilm 映射画幅、轨道与片段长度', () => {
  const timeline = mapStudioFilm(
    {
      rev: 'abc123',
      doc: {
        stage: { w: 1080, h: 1920 },
        tracks: [
          {
            clips: [
              { id: 'a', src: 'assets/a.mp4', at: 0, time: [0, 4], speed: 1 },
              { id: 'b', src: 'assets/b.png', at: 4, time: [0, 3] },
            ],
          },
          { muted: true, clips: [{ id: 'c', src: 'assets/c.mp3', at: 0 }] },
          { captions: { src: 'captions/zh.vtt' }, clips: [] },
        ],
      },
      problems: [],
    },
    { 'assets/c.mp3': 6 }
  );

  assert.equal(timeline.rev, 'abc123');
  assert.deepEqual(timeline.stage, { width: 1080, height: 1920 });
  assert.equal(timeline.tracks.length, 3);
  assert.equal(timeline.tracks[0].clips[0].length, 4);
  assert.equal(timeline.tracks[0].clips[1].kind, 'still');
  assert.equal(timeline.tracks[1].muted, true);
  // 没有显式区间的声音用引擎量出来的时长算长度。
  assert.equal(timeline.tracks[1].clips[0].length, 6);
  assert.equal(timeline.tracks[2].captionsSrc, 'captions/zh.vtt');
  // 字幕轨不计入影片总长。
  assert.equal(timeline.durationSec, 7);
});

test('filmClipLength 按 speed 折算，未知时长返回 null', () => {
  assert.equal(
    filmClipLength({ src: 'a.mp4', time: [2, 6], speed: 2 }, null),
    2
  );
  assert.equal(filmClipLength({ src: 'a.mp4', speed: 1 }, 10), 10);
  assert.equal(filmClipLength({ src: 'a.png' }, null), null);
  assert.equal(filmClipLength({ src: 'a.mp4' }, null), null);
});

test('素材铺设：画面首尾相接，声音另起一轨，重复执行幂等', () => {
  const empty = mapStudioFilm({ rev: 'r0', doc: { stage: {}, tracks: [] } });
  const materials = [
    material('n1', 'video', 5),
    material('n2', 'image'),
    material('n3', 'audio', 8),
  ];

  const ops = buildMaterialInsertOps(empty, materials);
  assert.equal(ops.length, 3);
  assert.deepEqual(
    ops.map((op) => [op.clip.id, op.at, op.track]),
    [
      ['m-n1', 0, { insert: 0 }],
      ['m-n2', 5, 0],
      ['m-n3', 0, { insert: 1 }],
    ]
  );
  // 静态图默认停留 4 秒。
  assert.deepEqual(ops[1].clip.time, [0, 4]);

  const laid = mapStudioFilm({
    rev: 'r1',
    doc: {
      stage: { w: 1920, h: 1080 },
      tracks: [
        {
          clips: [
            { id: 'm-n1', src: 'assets/n1.mp4', at: 0, time: [0, 5] },
            { id: 'm-n2', src: 'assets/n2.png', at: 5, time: [0, 4] },
          ],
        },
        { clips: [{ id: 'm-n3', src: 'assets/n3.mp3', at: 0, time: [0, 8] }] },
      ],
    },
  });
  assert.deepEqual(buildMaterialInsertOps(laid, materials), []);

  // 新素材接在画面末尾，而不是覆盖已剪好的时间线。
  const next = buildMaterialInsertOps(laid, [...materials, material('n4', 'video', 2)]);
  assert.equal(next.length, 1);
  assert.equal(next[0].at, 9);
  assert.equal(next[0].track, 0);
});

test('filmAssetPath 一个节点一个文件，扩展名按 MIME 或地址推断', () => {
  assert.equal(
    filmAssetPath({ nodeId: 'n1', kind: 'video', url: 'https://cdn.test/x.mp4?k=1' }),
    'assets/n1.mp4'
  );
  assert.equal(
    filmAssetPath({ nodeId: 'n2', kind: 'image', url: 'data:image/webp;base64,AAAA' }),
    'assets/n2.webp'
  );
  assert.equal(
    filmAssetPath({ nodeId: 'n3', kind: 'audio', url: 'https://cdn.test/voice' }),
    'assets/n3.mp3'
  );
  assert.equal(filmClipIdFor('node 42!'), 'm-node42');
});

function graphWithFilm(): SerializedCanvasGraph {
  const graph = createEmptyCanvasGraph();
  const image = createDefaultCanvasNodeData('image');
  const video = createDefaultCanvasNodeData('video');
  const film = createDefaultCanvasNodeData('film');
  if (image.nodeType === 'image') {
    image.image = { url: 'https://cdn.test/still.png', source: 'generated' };
  }
  if (video.nodeType === 'video') {
    video.video = {
      url: 'https://cdn.test/shot.mp4',
      source: 'generated',
      durationSec: 6,
    };
  }
  graph.nodes = [
    { id: 'video-1', type: 'video', position: { x: 0, y: 0 }, data: video },
    { id: 'image-1', type: 'image', position: { x: 300, y: 0 }, data: image },
    { id: 'film-1', type: 'film', position: { x: 600, y: 0 }, data: film },
  ];
  graph.edges = [
    { id: 'e1', source: 'image-1', target: 'film-1' },
    { id: 'e2', source: 'video-1', target: 'film-1' },
  ];
  return graph;
}

test('影片描述符按画布位置收素材，与连线先后无关', () => {
  const descriptor = buildCanvasFilmTaskDescriptor(graphWithFilm(), 'film-1');
  assert.ok('kind' in descriptor);
  assert.equal(descriptor.scene, 'film-export');
  assert.deepEqual(
    descriptor.materials.map((item) => [item.nodeId, item.kind, item.durationSec]),
    [
      ['video-1', 'video', 6],
      ['image-1', 'image', null],
    ]
  );
  assert.equal(descriptor.exportRequest.codec, 'h264');
  assert.equal(descriptor.exportRequest.fps, 30);
});

test('没有素材的影片节点给出明确错误', () => {
  const graph = createEmptyCanvasGraph();
  graph.nodes = [
    {
      id: 'film-1',
      type: 'film',
      position: { x: 0, y: 0 },
      data: createDefaultCanvasNodeData('film'),
    },
  ];
  const descriptor = buildCanvasFilmTaskDescriptor(graph, 'film-1');
  assert.ok(!('kind' in descriptor));
  assert.equal(descriptor.code, 'no_material');
});
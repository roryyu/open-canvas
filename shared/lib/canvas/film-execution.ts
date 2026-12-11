/**
 * 影片节点的执行描述符：把上游素材收齐，交给本地影片引擎。
 *
 * 与生成类节点不同，这里不涉及任何提供方与 Key：剪辑与渲染都在本机的 OpenFilm Studio 里完成。
 * 纯函数，便于单测；真正的 IO 在 lib/film 与 local-film-runner。
 */

import {
  resolveCanvasNodeInputs,
  type ResolvedCanvasNodeInputs,
} from '@/shared/lib/canvas/execution';
import {
  getCanvasNodeById,
  normalizeCanvasNodeData,
  type CanvasFilmScene,
  type SerializedCanvasGraph,
} from '@/shared/lib/canvas/types';
import { filmAssetPath } from '@/shared/lib/film/material';
import type {
  FilmExportRequest,
  FilmMaterial,
} from '@/shared/lib/film/types';

export interface CanvasFilmTaskDescriptor {
  kind: 'film';
  scene: CanvasFilmScene;
  nodeId: string;
  stage: { width: number; height: number };
  exportRequest: FilmExportRequest;
  materials: FilmMaterial[];
  inputs: ResolvedCanvasNodeInputs;
}

export type CanvasFilmBuildError = {
  ok: false;
  code: 'node_not_found' | 'not_a_film_node' | 'no_material';
  message: string;
};

/** 素材铺设顺序：按上游节点在画布上的位置（先左后右、先上后下），与连线先后无关。 */
function materialOrder(
  graph: SerializedCanvasGraph,
  nodeId: string
): number {
  const node = getCanvasNodeById(graph, nodeId);
  if (!node) {
    return Number.MAX_SAFE_INTEGER;
  }
  return node.position.x * 100_000 + node.position.y;
}

export function buildCanvasFilmTaskDescriptor(
  graph: SerializedCanvasGraph,
  nodeId: string
): CanvasFilmTaskDescriptor | CanvasFilmBuildError {
  const node = getCanvasNodeById(graph, nodeId);
  if (!node) {
    return {
      ok: false,
      code: 'node_not_found',
      message: '未找到对应的画布节点。',
    };
  }

  const nodeData = normalizeCanvasNodeData(node.type, node.data);
  if (nodeData.nodeType !== 'film') {
    return {
      ok: false,
      code: 'not_a_film_node',
      message: '该节点不是影片节点。',
    };
  }

  const inputs = resolveCanvasNodeInputs(graph, nodeId);
  const materials: FilmMaterial[] = [];

  const push = (
    items: Array<{ nodeId: string; url: string; durationSec?: number }>,
    kind: FilmMaterial['kind']
  ) => {
    for (const item of items) {
      const source = getCanvasNodeById(graph, item.nodeId);
      const sourceData = source
        ? normalizeCanvasNodeData(source.type, source.data)
        : null;
      materials.push({
        nodeId: item.nodeId,
        kind,
        url: item.url,
        assetPath: filmAssetPath({ nodeId: item.nodeId, kind, url: item.url }),
        title: sourceData?.title || item.nodeId,
        durationSec:
          typeof item.durationSec === 'number' && item.durationSec > 0
            ? item.durationSec
            : null,
      });
    }
  };

  push(inputs.imageInputs, 'image');
  push(inputs.videoInputs, 'video');
  push(inputs.audioInputs, 'audio');
  materials.sort(
    (a, b) => materialOrder(graph, a.nodeId) - materialOrder(graph, b.nodeId)
  );

  if (materials.length === 0) {
    return {
      ok: false,
      code: 'no_material',
      message: '影片节点还没有素材：先连入图片、视频或音频节点。',
    };
  }

  const fps = Number(nodeData.exportFps);

  return {
    kind: 'film',
    scene: 'film-export',
    nodeId,
    stage: { width: nodeData.stageWidth, height: nodeData.stageHeight },
    exportRequest: {
      codec: nodeData.exportCodec,
      fps: Number.isFinite(fps) && fps > 0 ? fps : 30,
      frame: 'native',
      shortEdge: 0,
    },
    materials,
    inputs,
  };
}
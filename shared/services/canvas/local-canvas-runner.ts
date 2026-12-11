import { resolveGenerationConfig } from '@/lib/provider-settings';
import {
  assertMediaResult,
  createProviderMedia,
  queryProviderMedia,
  providerKeyFingerprint,
  resolveRunConfig,
  runProviderText,
  validateGenerationConfig,
} from '@/shared/services/canvas/generation-providers';
import type { ProviderSettings } from '@/lib/types';
import {
  buildCanvasNodeTaskDescriptor,
  type CanvasMediaTaskDescriptor,
  type CanvasTextTaskDescriptor,
} from '@/shared/lib/canvas/execution';
import {
  getCanvasNodeById,
  normalizeCanvasNodeData,
  type CanvasNodeMedia,
  type CanvasNodePatch,
} from '@/shared/lib/canvas/types';
import {
  applyLocalCanvasNodePatch,
  createLocalCanvasRun,
  findLocalCanvasDocumentById,
  findLocalCanvasRun,
  updateLocalCanvasRun,
} from '@/shared/models/local-canvas-store';
import {
  executeLocalFilmNode,
  queryLocalFilmNodeRun,
} from '@/shared/services/canvas/local-film-runner';

function nowIso() {
  return new Date().toISOString();
}

function safeProviderError(error: unknown, settings: ProviderSettings) {
  let message = error instanceof Error ? error.message : '生成失败。';
  for (const secret of [
    settings.text.apiKey,
    settings.image.apiKey,
    settings.video.apiKey,
    settings.cyberbaraApiKey,
    settings.openrouterApiKey,
    settings.replicateApiToken,
  ]) {
    if (secret.trim())
      message = message.split(secret.trim()).join('[REDACTED]');
  }
  return message;
}

function buildInputSummary(
  inputs:
    CanvasMediaTaskDescriptor['inputs'] | CanvasTextTaskDescriptor['inputs']
) {
  return {
    textInputs: inputs.textInputs.length,
    imageInputs: inputs.imageInputs.map((item) => item.url),
    styleReferenceInputs: inputs.styleReferenceInputs.map((item) => item.url),
    omniReferenceInputs: inputs.omniReferenceInputs.map((item) => item.url),
    videoInputs: inputs.videoInputs.map((item) => item.url),
    audioInputs: inputs.audioInputs.map((item) => item.url),
  };
}

function createGeneratedMedia(
  url: string,
  nodeType: 'image' | 'video'
): CanvasNodeMedia {
  return {
    url,
    source: 'generated',
    mimeType:
      url.match(/^data:([^;]+);/)?.[1] ||
      (nodeType === 'image' ? 'image/png' : 'video/mp4'),
  };
}

async function failRun(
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
    errorCode: 'generation_failed',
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
  };
  const canvas = await applyLocalCanvasNodePatch({
    canvasId,
    patch: nodePatch,
  });
  return { run, nodePatch, revision: canvas?.revision ?? null };
}

export async function executeLocalCanvasNode({
  canvasId,
  nodeId,
  revision,
  triggerType,
  settings,
}: {
  canvasId: string;
  nodeId: string;
  revision: number;
  triggerType: 'manual' | 'retry';
  settings: ProviderSettings;
}) {
  const canvas = await findLocalCanvasDocumentById(canvasId);
  if (!canvas) {
    throw new Error('canvas not found');
  }

  if (canvas.revision !== revision) {
    throw new Error('revision_conflict');
  }

  const node = getCanvasNodeById(canvas.graph, nodeId);
  if (!node) {
    throw new Error('node_not_found');
  }

  const nodeData = normalizeCanvasNodeData(node.type, node.data);
  // 影片节点走本地影片引擎，与生成提供方无关。
  if (nodeData.nodeType === 'film') {
    return executeLocalFilmNode({ canvasId, nodeId, revision, triggerType });
  }
  if (nodeData.nodeType === 'audio' || nodeData.nodeType === 'note') {
    throw new Error('当前节点不支持生成。');
  }
  const config = resolveGenerationConfig(settings, nodeData.nodeType);
  validateGenerationConfig(config);
  const descriptor = buildCanvasNodeTaskDescriptor(
    canvas.graph,
    nodeId,
    config
  );
  if ('kind' in descriptor === false) {
    throw new Error(descriptor.message);
  }

  const run = await createLocalCanvasRun({
    canvasId,
    userId: 'local-user',
    nodeId,
    nodeType: nodeData.nodeType,
    status: 'running',
    triggerType,
    scene: descriptor.scene,
    provider: config.provider,
    model:
      descriptor.kind === 'media' ? descriptor.publicModel : descriptor.model,
    prompt: descriptor.prompt,
    aiTaskId: null,
    costCredits: 0,
    inputSummary: buildInputSummary(descriptor.inputs),
    requestPayload:
      descriptor.kind === 'text'
        ? {
            providerBaseUrl: config.baseUrl,
            providerKeyFingerprint: providerKeyFingerprint(config.apiKey),
            model: descriptor.model,
            prompt: descriptor.prompt,
          }
        : {
            providerBaseUrl: config.baseUrl,
            providerKeyFingerprint: providerKeyFingerprint(config.apiKey),
            model: descriptor.publicModel,
            prompt: descriptor.prompt,
            options: descriptor.options,
            scene: descriptor.scene,
          },
    responsePayload: null,
    outputAsset: null,
    errorCode: null,
    errorMessage: null,
    finishedAt: null,
  });

  try {
    if (descriptor.kind === 'text') {
      const result = await runProviderText(config, descriptor);

      const completedAt = nowIso();
      await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'success',
        responsePayload: { text: result.text },
        finishedAt: completedAt,
      });

      const nodePatch: CanvasNodePatch = {
        nodeId,
        status: 'success',
        errorMessage: null,
        lastRunId: run.id,
        lastCompletedAt: completedAt,
        lastScene: descriptor.scene,
        costCredits: 0,
        plainText: result.text,
      };
      const updatedCanvas = await applyLocalCanvasNodePatch({
        canvasId,
        patch: nodePatch,
      });
      if (!updatedCanvas) {
        throw new Error('canvas patch failed');
      }

      const completedRun = await findLocalCanvasRun({
        canvasId,
        runId: run.id,
      });
      return {
        run: completedRun || {
          ...run,
          status: 'success',
          finishedAt: completedAt,
        },
        nodePatch,
        revision: updatedCanvas.revision,
      };
    }

    const mediaDescriptor = descriptor;
    const result = await createProviderMedia(
      config,
      mediaDescriptor,
      nodeData.nodeType === 'image' ? 'image' : 'video'
    );
    assertMediaResult(result);

    const nodePatch: CanvasNodePatch = {
      nodeId,
      status: result.status === 'success' ? 'success' : 'running',
      errorMessage: null,
      lastRunId: run.id,
      lastCompletedAt: result.status === 'success' ? nowIso() : null,
      lastScene: mediaDescriptor.scene,
      costCredits: 0,
    };

    if (result.status === 'success' && result.outputMediaUrl) {
      const media = createGeneratedMedia(
        result.outputMediaUrl,
        nodeData.nodeType === 'image' ? 'image' : 'video'
      );
      if (nodeData.nodeType === 'image') {
        nodePatch.image = media;
        nodePatch.imageOutputs = [media];
        nodePatch.selectedImageIndex = 0;
      } else {
        nodePatch.video = media;
        nodePatch.videoHistory = [media];
        nodePatch.selectedVideoIndex = 0;
      }
    }

    await updateLocalCanvasRun({
      canvasId,
      runId: run.id,
      status: result.status === 'success' ? 'success' : 'running',
      aiTaskId: result.predictionId,
      responsePayload: {
        predictionId: result.predictionId,
        outputMediaUrl: result.outputMediaUrl,
      },
      outputAsset:
        result.status === 'success' && result.outputMediaUrl
          ? createGeneratedMedia(
              result.outputMediaUrl,
              nodeData.nodeType === 'image' ? 'image' : 'video'
            )
          : null,
      finishedAt: result.status === 'success' ? nowIso() : null,
    });

    const updatedCanvas = await applyLocalCanvasNodePatch({
      canvasId,
      patch: nodePatch,
    });
    if (!updatedCanvas) {
      throw new Error('canvas patch failed');
    }

    const currentRun = await findLocalCanvasRun({ canvasId, runId: run.id });
    return {
      run: currentRun || run,
      nodePatch,
      revision: updatedCanvas.revision,
    };
  } catch (error) {
    const message = safeProviderError(error, settings);
    await failRun(canvasId, run.id, nodeId, message);
    throw new Error(message);
  }
}

export async function queryLocalCanvasNodeRun({
  canvasId,
  runId,
  settings,
}: {
  canvasId: string;
  runId: string;
  settings: ProviderSettings;
}) {
  const run = await findLocalCanvasRun({ canvasId, runId });
  if (!run) {
    throw new Error('run not found');
  }
  if (run.nodeType === 'film') {
    return queryLocalFilmNodeRun({ canvasId, runId });
  }

  if (
    run.status === 'success' ||
    run.status === 'failed' ||
    run.status === 'canceled' ||
    !run.aiTaskId
  ) {
    return {
      run,
      nodePatch: null,
      revision: null,
    };
  }

  const config = resolveRunConfig(settings, run);
  // 网络/鉴权失败保留运行态，用户修复配置后可以继续查询同一个任务。
  let task;
  try {
    task = await queryProviderMedia(config, run.aiTaskId);
  } catch (error) {
    throw new Error(safeProviderError(error, settings));
  }
  try {
    assertMediaResult(task);
  } catch (error) {
    return failRun(
      canvasId,
      runId,
      run.nodeId,
      safeProviderError(error, settings)
    );
  }

  if (task.status === 'running') {
    const nextRun = await updateLocalCanvasRun({
      canvasId,
      runId,
      status: 'running',
      responsePayload: {
        predictionId: task.predictionId,
        outputMediaUrl: task.outputMediaUrl,
      },
    });

    return {
      run: nextRun || run,
      nodePatch: null,
      revision: null,
    };
  }

  const completedAt = nowIso();
  const media = createGeneratedMedia(
    task.outputMediaUrl,
    run.nodeType === 'image' ? 'image' : 'video'
  );
  const nextRun = await updateLocalCanvasRun({
    canvasId,
    runId,
    status: 'success',
    outputAsset: media,
    finishedAt: completedAt,
    responsePayload: {
      predictionId: task.predictionId,
      outputMediaUrl: task.outputMediaUrl,
    },
  });

  const nodePatch: CanvasNodePatch = {
    nodeId: run.nodeId,
    status: 'success',
    errorMessage: null,
    lastRunId: run.id,
    lastCompletedAt: completedAt,
    lastScene: run.scene,
    costCredits: 0,
  };

  if (run.nodeType === 'image') {
    nodePatch.image = media;
    nodePatch.imageOutputs = [media];
    nodePatch.selectedImageIndex = 0;
  } else if (run.nodeType === 'video') {
    nodePatch.video = media;
    nodePatch.videoHistory = [media];
    nodePatch.selectedVideoIndex = 0;
  }

  const updatedCanvas = await applyLocalCanvasNodePatch({
    canvasId,
    patch: nodePatch,
  });

  return {
    run: nextRun || run,
    nodePatch,
    revision: updatedCanvas?.revision ?? null,
  };
}

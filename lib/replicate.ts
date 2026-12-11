import { normalizeProviderBaseUrl } from '@/lib/provider-settings';

function getReplicateHeaders(apiToken: string) {
  const normalizedApiToken = apiToken.trim();
  if (!normalizedApiToken) {
    throw new Error('Missing Replicate API token');
  }

  return {
    Authorization: `Token ${normalizedApiToken}`,
    'Content-Type': 'application/json',
    Prefer: 'wait',
  };
}

function normalizeReplicateInput({
  prompt,
  inputJson,
  mediaUrl,
  mediaKind,
}: {
  prompt: string;
  inputJson: string;
  mediaUrl?: string | null;
  mediaKind?: 'image' | 'video' | null;
}) {
  const normalizedPrompt = prompt.trim();
  if (!normalizedPrompt) {
    throw new Error('Replicate node requires a prompt');
  }

  let parsedInput: Record<string, unknown> = {};
  if (inputJson.trim()) {
    try {
      const parsed = JSON.parse(inputJson) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Advanced input JSON must be an object');
      }
      parsedInput = parsed;
    } catch (error) {
      throw new Error(
        error instanceof Error ? error.message : 'Invalid advanced input JSON'
      );
    }
  }

  if (parsedInput.prompt === undefined) {
    parsedInput.prompt = normalizedPrompt;
  }

  if (mediaUrl) {
    const inputMediaKeys = [
      'image',
      'input_image',
      'start_image',
      'first_frame_image',
      'input_video',
    ];
    const hasMediaKey = inputMediaKeys.some(
      (key) => parsedInput[key] !== undefined
    );

    if (!hasMediaKey) {
      if (mediaKind === 'video') {
        parsedInput.input_video = mediaUrl;
      } else {
        parsedInput.image = mediaUrl;
      }
    }
  }

  return parsedInput;
}

function normalizeReplicateOutput(prediction: {
  output?: unknown;
  status?: string;
  error?: string | null;
  id: string;
}) {
  const output = prediction.output;
  if (typeof output === 'string') {
    return output;
  }

  if (Array.isArray(output)) {
    const firstUrl = output.find((item) => typeof item === 'string');
    if (typeof firstUrl === 'string') {
      return firstUrl;
    }
  }

  return '';
}

export async function createReplicatePrediction({
  apiToken,
  baseUrl = 'https://api.replicate.com/v1',
  model,
  prompt,
  inputJson,
  mediaUrl,
  mediaKind,
}: {
  apiToken: string;
  baseUrl?: string;
  model: string;
  prompt: string;
  inputJson: string;
  mediaUrl?: string | null;
  mediaKind?: 'image' | 'video' | null;
}) {
  const normalizedModel = model.trim();
  if (!normalizedModel) {
    throw new Error('Image and video nodes require a Replicate model slug');
  }

  const input = normalizeReplicateInput({
    prompt,
    inputJson,
    mediaUrl,
    mediaKind,
  });

  const match = /^([\w.-]+)\/([\w.-]+)(?::([a-f0-9]+))?$/.exec(normalizedModel);
  if (!match) {
    throw new Error(
      'Replicate 模型格式应为 owner/name 或 owner/name:version。'
    );
  }
  const [, owner, name, version] = match;
  const endpoint = version
    ? '/predictions'
    : `/models/${owner}/${name}/predictions`;
  const response = await fetch(
    `${normalizeProviderBaseUrl(baseUrl)}${endpoint}`,
    {
      method: 'POST',
      redirect: 'error',
      headers: getReplicateHeaders(apiToken),
      body: JSON.stringify(version ? { version, input } : { input }),
    }
  );

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      (payload as { detail?: string; error?: string })?.detail ||
      (payload as { error?: string })?.error ||
      `Replicate request failed with status ${response.status}`;
    throw new Error(message);
  }

  const prediction = payload as {
    id: string;
    status?: string;
    output?: unknown;
    error?: string | null;
  };

  return {
    predictionId: prediction.id,
    status: prediction.status || 'starting',
    outputMediaUrl:
      prediction.status === 'succeeded'
        ? normalizeReplicateOutput(prediction)
        : '',
    errorMessage:
      prediction.error ||
      (prediction.status === 'canceled'
        ? 'Replicate prediction was canceled'
        : ''),
  };
}

export async function queryReplicatePrediction({
  apiToken,
  baseUrl = 'https://api.replicate.com/v1',
  predictionId,
}: {
  apiToken: string;
  baseUrl?: string;
  predictionId: string;
}) {
  const response = await fetch(
    `${normalizeProviderBaseUrl(baseUrl)}/predictions/${encodeURIComponent(predictionId)}`,
    {
      redirect: 'error',
      headers: getReplicateHeaders(apiToken),
    }
  );

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      (payload as { detail?: string; error?: string })?.detail ||
      (payload as { error?: string })?.error ||
      `Replicate query failed with status ${response.status}`;
    throw new Error(message);
  }

  const prediction = payload as {
    id: string;
    status?: string;
    output?: unknown;
    error?: string | null;
  };

  return {
    predictionId: prediction.id,
    status: prediction.status || 'starting',
    outputMediaUrl:
      prediction.status === 'succeeded'
        ? normalizeReplicateOutput(prediction)
        : '',
    errorMessage:
      prediction.status === 'failed'
        ? prediction.error || 'Replicate prediction failed'
        : '',
  };
}

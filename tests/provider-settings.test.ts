import assert from 'node:assert/strict';
import test from 'node:test';

import {
  VIDEO_PROVIDER_DEFAULTS,
  applyEnvProviderDefaults,
  normalizeProviderBaseUrl,
  normalizeProviderSettings,
  parseProviderInput,
  readEnvProviderDefaults,
  resolveGenerationConfig,
  validateProviderSettings,
} from '@/lib/provider-settings';
import {
  parseProviderSettingsCookie,
  serializeProviderSettingsCookie,
} from '@/lib/provider-settings-cookie';

const config = (
  provider: 'openai-compatible' | 'replicate',
  apiKey: string
) => ({
  provider,
  apiKey,
  baseUrl: '',
  model: 'test-model',
  inputJson: '',
});

test('旧配置和旧 Cookie 补全三类默认设置，保留共享 Key', () => {
  const legacy = {
    cyberbaraApiKey: 'test-legacy-key',
    cyberbaraBaseUrl: 'https://legacy.example',
  };
  const settings = normalizeProviderSettings(legacy);
  assert.equal(
    resolveGenerationConfig(settings, 'image').apiKey,
    legacy.cyberbaraApiKey
  );
  assert.equal(
    resolveGenerationConfig(settings, 'video').baseUrl,
    legacy.cyberbaraBaseUrl
  );
  assert.equal(
    resolveGenerationConfig(settings, 'text').baseUrl,
    'https://api.kie.ai'
  );
  const cookie = Buffer.from(JSON.stringify(legacy)).toString('base64url');
  assert.deepEqual(parseProviderSettingsCookie(cookie), settings);
  assert.deepEqual(
    parseProviderSettingsCookie('invalid'),
    normalizeProviderSettings(null)
  );
});

test('三类配置独立，Cookie 往返不改变配置，超限明确拒绝', () => {
  const settings = normalizeProviderSettings({
    text: config('openai-compatible', 'test-text-key'),
    image: config('openai-compatible', 'test-image-key'),
    video: config('replicate', 'test-video-key'),
  });
  assert.ok(validateProviderSettings(settings).success);
  for (const kind of ['text', 'image', 'video'] as const) {
    assert.equal(
      resolveGenerationConfig(settings, kind).apiKey,
      `test-${kind}-key`
    );
  }
  assert.deepEqual(
    parseProviderSettingsCookie(serializeProviderSettingsCookie(settings)),
    settings
  );
  settings.text.inputJson = JSON.stringify({ large: 'x'.repeat(4000) });
  assert.throws(() => serializeProviderSettingsCookie(settings), /Cookie/);
});

test('不支持的 provider/type 组合及非法参数无法保存', () => {
  const settings = normalizeProviderSettings({
    video: config('openai-compatible', 'test-key'),
  });
  assert.equal(validateProviderSettings(settings).success, false);
  assert.throws(() => resolveGenerationConfig(settings, 'video'), /不支持/);
  for (const inputJson of ['[]', 'null', '1', '{']) {
    assert.throws(() => parseProviderInput(inputJson));
    assert.equal(
      validateProviderSettings(
        normalizeProviderSettings({
          image: { ...config('openai-compatible', ''), inputJson },
        })
      ).success,
      false
    );
  }
  assert.deepEqual(parseProviderInput(''), {});
});

test('Seedance / H3 独立设置支持预设、自定义端点与 Cookie 往返', () => {
  for (const provider of ['ark', 'minimax'] as const) {
    const defaults = VIDEO_PROVIDER_DEFAULTS[provider];
    for (const model of defaults.models) {
      const settings = normalizeProviderSettings({
        video: { provider, apiKey: 'test-video-key', baseUrl: '', model: model.id, inputJson: '{}' },
      });
      assert.ok(validateProviderSettings(settings).success);
      assert.equal(resolveGenerationConfig(settings, 'video').baseUrl, defaults.baseUrl);
      assert.equal(resolveGenerationConfig(settings, 'video').model, model.id);
      assert.deepEqual(parseProviderSettingsCookie(serializeProviderSettingsCookie(settings)), settings);
      settings.video.baseUrl = 'https://gateway.example/custom/api/';
      settings.video.model = 'custom-endpoint-id';
      const resolved = resolveGenerationConfig(settings, 'video');
      assert.equal(resolved.baseUrl, 'https://gateway.example/custom/api');
      assert.equal(resolved.model, 'custom-endpoint-id');
      for (const kind of ['image', 'text'] as const) {
        const invalid = { ...settings, [kind]: settings.video };
        assert.equal(validateProviderSettings(invalid).success, false);
        assert.throws(() => resolveGenerationConfig(invalid, kind), /不支持/);
      }
      settings.video.apiKey = '';
      settings.cyberbaraApiKey = 'test-legacy-key';
      assert.equal(resolveGenerationConfig(settings, 'video').apiKey, '');
    }
  }
});

test('Base URL 保留 API 路径、去尾斜杠，禁止 URL 内凭据及非 HTTP 协议', () => {
  assert.equal(
    normalizeProviderBaseUrl(' https://gateway.example/api/v1/// '),
    'https://gateway.example/api/v1'
  );
  for (const baseUrl of [
    'file:///etc/passwd',
    'https://user:password@example.com',
    'https://a.example?key=secret',
    'https://a.example#secret',
    'bad-url',
  ]) {
    assert.throws(() => normalizeProviderBaseUrl(baseUrl));
    assert.equal(
      validateProviderSettings(
        normalizeProviderSettings({
          text: { ...config('openai-compatible', ''), baseUrl },
        })
      ).success,
      false
    );
  }
});

test('.env 作为默认值兜底：Cookie 未配置时生效，已配置时不覆盖', () => {
  const env = {
    VIDEO_PROVIDER: 'ark',
    VIDEO_API_KEY: 'env-video-key',
    VIDEO_MODEL: 'dreamina-seedance-2-5-260628',
    VIDEO_INPUT_JSON: '{"duration":5}',
    TEXT_PROVIDER: 'openai-compatible',
    TEXT_API_KEY: 'env-text-key',
    TEXT_MODEL: 'gpt-4.1-mini',
    CYBERBARA_API_KEY: 'env-cyberbara-key',
    STORAGE_PROVIDER: 's3-compatible',
    STORAGE_S3_BUCKET: 'env-bucket',
  };
  // Cookie 全空：三类生成配置全部走 env。
  const empty = normalizeProviderSettings(null);
  const fromEnv = applyEnvProviderDefaults(empty, env);
  assert.equal(fromEnv.video.provider, 'ark');
  assert.equal(fromEnv.video.apiKey, 'env-video-key');
  assert.equal(fromEnv.video.model, 'dreamina-seedance-2-5-260628');
  assert.equal(fromEnv.video.inputJson, '{"duration":5}');
  assert.equal(resolveGenerationConfig(fromEnv, 'video').baseUrl, VIDEO_PROVIDER_DEFAULTS.ark.baseUrl);
  assert.equal(fromEnv.text.provider, 'openai-compatible');
  assert.equal(fromEnv.text.apiKey, 'env-text-key');
  assert.equal(fromEnv.cyberbaraApiKey, 'env-cyberbara-key');
  assert.equal(fromEnv.storageProvider, 's3-compatible');
  assert.equal(fromEnv.storageS3Bucket, 'env-bucket');

  // Cookie 已配置 video：不被 env 覆盖；其他未配置的 kind 仍走 env。
  const partial = normalizeProviderSettings({
    video: { provider: 'minimax', apiKey: 'cookie-key', baseUrl: '', model: 'MiniMax-H3', inputJson: '' },
  });
  const merged = applyEnvProviderDefaults(partial, env);
  assert.equal(merged.video.provider, 'minimax');
  assert.equal(merged.video.apiKey, 'cookie-key');
  assert.equal(merged.text.provider, 'openai-compatible');
  assert.equal(merged.text.apiKey, 'env-text-key');

  // 非法 provider / kind 组合被忽略，不污染默认值。
  const bad = readEnvProviderDefaults({ TEXT_PROVIDER: 'ark', TEXT_API_KEY: 'x' });
  assert.equal(bad.text, undefined);
  // 完全空 env 不改变设置。
  assert.deepEqual(applyEnvProviderDefaults(empty, {}), empty);
});

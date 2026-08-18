import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSignalingUrl, createAppServer, getAllowedRegions, getRuntimeConfig, loadEnvFile, validateSignalingInput } from '../server.js';

test('buildSignalingUrl 构造固定的 multimodal-dialog 推理地址', () => {
  assert.equal(
    buildSignalingUrl('llm-example123', 'cn-beijing'),
    'https://llm-example123.cn-beijing.maas.aliyuncs.com/api/v1/webrtc/inference?model=multimodal-dialog',
  );
});

test('validateSignalingInput 接受合法输入并拒绝主机注入', () => {
  const valid = validateSignalingInput(
    { workspaceId: 'llm-example123', region: 'cn-beijing', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1' },
    ['cn-beijing'],
  );
  assert.equal(valid.workspaceId, 'llm-example123');

  assert.throws(
    () => validateSignalingInput(
      { workspaceId: 'evil.example.com', region: 'cn-beijing', sdp: 'v=0\r\n' },
      ['cn-beijing'],
    ),
    /Workspace ID/,
  );
});

test('validateSignalingInput 拒绝未允许地域和无效 SDP', () => {
  assert.throws(
    () => validateSignalingInput(
      { workspaceId: 'llm-example123', region: 'us-west-1', sdp: 'v=0\r\n' },
      ['cn-beijing'],
    ),
    /不支持的地域/,
  );
  assert.throws(
    () => validateSignalingInput(
      { workspaceId: 'llm-example123', region: 'cn-beijing', sdp: 'not-sdp' },
      ['cn-beijing'],
    ),
    /SDP/,
  );
});

test('getAllowedRegions 去重并清理空值', () => {
  assert.deepEqual(getAllowedRegions('cn-beijing, ap-southeast-1,cn-beijing'), ['cn-beijing', 'ap-southeast-1']);
});

test('loadEnvFile 不覆盖已存在环境变量', () => {
  const key = 'WEBRTC_DEMO_TEST_ENV';
  process.env[key] = 'existing';
  loadEnvFile(`${key}=replacement\nWEBRTC_DEMO_NEW_ENV=\"new value\"`);
  assert.equal(process.env[key], 'existing');
  assert.equal(process.env.WEBRTC_DEMO_NEW_ENV, 'new value');
  delete process.env[key];
  delete process.env.WEBRTC_DEMO_NEW_ENV;
});

test('getRuntimeConfig 检查纯语音测试所需的三项配置', () => {
  const incomplete = getRuntimeConfig({ BAILIAN_REGION: 'cn-beijing' });
  assert.equal(incomplete.ready, false);
  assert.deepEqual(incomplete.missing, ['DASHSCOPE_API_KEY', 'BAILIAN_WORKSPACE_ID', 'BAILIAN_APP_ID']);

  const complete = getRuntimeConfig({
    DASHSCOPE_API_KEY: 'test-key',
    BAILIAN_WORKSPACE_ID: 'llm-example123',
    BAILIAN_APP_ID: 'app-example123',
    BAILIAN_REGION: 'cn-beijing',
  });
  assert.equal(complete.ready, true);
  assert.equal(complete.ttsVoice, '');
});

test('health 接口只向浏览器返回非敏感会话配置', async () => {
  const server = createAppServer({
    apiKey: 'secret-test-key',
    workspaceId: 'llm-example123',
    appId: 'app-example123',
    region: 'cn-beijing',
    ttsVoice: 'longanhuan_v3.6',
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    const body = await response.json();
    assert.equal(body.ready, true);
    assert.equal(body.config.workspaceId, 'llm-example123');
    assert.equal(body.config.appId, 'app-example123');
    assert.equal(body.config.ttsVoice, 'longanhuan_v3.6');
    assert.equal(JSON.stringify(body).includes('secret-test-key'), false);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

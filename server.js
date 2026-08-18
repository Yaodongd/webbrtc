import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = fileURLToPath(new URL('.', import.meta.url));
const publicDir = join(rootDir, 'public');
const DEFAULT_REGIONS = ['cn-beijing', 'ap-southeast-1'];
const MAX_SDP_BYTES = 256 * 1024;

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export function loadEnvFile(text) {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}

export async function loadLocalEnv() {
  try {
    loadEnvFile(await readFile(join(rootDir, '.env'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export function getAllowedRegions(raw = process.env.ALLOWED_REGIONS) {
  const values = raw?.split(',').map((item) => item.trim()).filter(Boolean);
  return values?.length ? [...new Set(values)] : DEFAULT_REGIONS;
}

export function getRuntimeConfig(env = process.env) {
  const config = {
    workspaceId: String(env.BAILIAN_WORKSPACE_ID || '').trim(),
    appId: String(env.BAILIAN_APP_ID || '').trim(),
    region: String(env.BAILIAN_REGION || 'cn-beijing').trim(),
    ttsVoice: String(env.BAILIAN_TTS_VOICE || '').trim(),
  };
  const missing = [];
  if (!env.DASHSCOPE_API_KEY) missing.push('DASHSCOPE_API_KEY');
  if (!config.workspaceId) missing.push('BAILIAN_WORKSPACE_ID');
  if (!config.appId) missing.push('BAILIAN_APP_ID');
  return { ...config, ready: missing.length === 0, missing };
}

export function validateSignalingInput(input, allowedRegions = getAllowedRegions()) {
  if (!input || typeof input !== 'object') throw new Error('请求体必须是 JSON 对象');

  const workspaceId = String(input.workspaceId || '').trim();
  const region = String(input.region || '').trim();
  const sdp = String(input.sdp || '');

  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{2,62}$/.test(workspaceId)) {
    throw new Error('Workspace ID 格式不正确');
  }
  if (!allowedRegions.includes(region)) {
    throw new Error(`不支持的地域：${region || '空'}`);
  }
  if (!sdp.startsWith('v=0')) throw new Error('Offer SDP 格式不正确');
  if (Buffer.byteLength(sdp, 'utf8') > MAX_SDP_BYTES) throw new Error('Offer SDP 过大');

  return { workspaceId, region, sdp };
}

export function buildSignalingUrl(workspaceId, region) {
  return `https://${workspaceId}.${region}.maas.aliyuncs.com/api/v1/webrtc/inference?model=multimodal-dialog`;
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_SDP_BYTES + 16 * 1024) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('请求体不是有效 JSON');
  }
}

export async function proxySdp(request, response, options = {}) {
  const apiKey = options.apiKey ?? process.env.DASHSCOPE_API_KEY;
  const runtime = getRuntimeConfig(process.env);
  const workspaceId = options.workspaceId ?? runtime.workspaceId;
  const region = options.region ?? runtime.region;
  const missing = [];
  if (!apiKey) missing.push('DASHSCOPE_API_KEY');
  if (!workspaceId) missing.push('BAILIAN_WORKSPACE_ID');
  if (missing.length) {
    sendJson(response, 503, { error: `服务端缺少配置：${missing.join(', ')}` });
    return;
  }

  try {
    const body = await readJson(request);
    const validated = validateSignalingInput(
      { workspaceId, region, sdp: body.sdp },
      options.allowedRegions ?? getAllowedRegions(),
    );
    const upstreamFetch = options.fetchImpl ?? fetch;
    const upstream = await upstreamFetch(buildSignalingUrl(validated.workspaceId, validated.region), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/sdp',
      },
      body: validated.sdp,
      signal: AbortSignal.timeout(30_000),
    });
    const text = await upstream.text();

    if (!upstream.ok) {
      let detail = text;
      try {
        const parsed = JSON.parse(text);
        detail = parsed.message || parsed.error?.message || parsed.error || text;
      } catch {
        // 百炼错误响应不一定是 JSON。
      }
      sendJson(response, upstream.status, {
        error: '百炼 SDP 交换失败',
        status: upstream.status,
        detail: String(detail).slice(0, 2000),
      });
      return;
    }

    response.writeHead(200, {
      'Content-Type': 'application/sdp; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(text);
  } catch (error) {
    const status = error.name === 'TimeoutError' ? 504 : 400;
    sendJson(response, status, { error: error.message || 'SDP 代理请求失败' });
  }
}

async function serveStatic(pathname, response) {
  const requested = pathname === '/' ? 'index.html' : pathname.slice(1);
  const safePath = normalize(requested).replace(/^(\.\.[/\\])+/, '');
  const filePath = join(publicDir, safePath);

  if (!filePath.startsWith(publicDir)) {
    sendJson(response, 404, { error: 'Not found' });
    return;
  }

  try {
    const content = await readFile(filePath);
    response.writeHead(200, {
      'Content-Type': mimeTypes[extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'microphone=(self), camera=(self)',
    });
    response.end(content);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    throw error;
  }
}

export function createAppServer(options = {}) {
  return createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    try {
      if (request.method === 'GET' && url.pathname === '/api/health') {
        const runtime = getRuntimeConfig(process.env);
        const effectiveApiKey = options.apiKey ?? process.env.DASHSCOPE_API_KEY;
        const effectiveWorkspaceId = options.workspaceId ?? runtime.workspaceId;
        const effectiveAppId = options.appId ?? runtime.appId;
        const missing = [];
        if (!effectiveApiKey) missing.push('DASHSCOPE_API_KEY');
        if (!effectiveWorkspaceId) missing.push('BAILIAN_WORKSPACE_ID');
        if (!effectiveAppId) missing.push('BAILIAN_APP_ID');
        sendJson(response, 200, {
          ok: true,
          ready: missing.length === 0,
          missing,
          config: {
            workspaceId: effectiveWorkspaceId,
            appId: effectiveAppId,
            region: options.region ?? runtime.region,
            ttsVoice: options.ttsVoice ?? runtime.ttsVoice,
            apiKeyConfigured: Boolean(effectiveApiKey),
          },
        });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/webrtc/sdp') {
        await proxySdp(request, response, options);
        return;
      }
      if (request.method === 'GET' || request.method === 'HEAD') {
        await serveStatic(url.pathname, response);
        return;
      }
      sendJson(response, 405, { error: 'Method not allowed' });
    } catch (error) {
      console.error('[server]', error);
      if (!response.headersSent) sendJson(response, 500, { error: '服务器内部错误' });
      else response.end();
    }
  });
}

async function start() {
  await loadLocalEnv();
  const port = Number(process.env.PORT || 3000);
  const server = createAppServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`百炼 WebRTC 全双工页面已启动：http://localhost:${port}`);
    if (!process.env.DASHSCOPE_API_KEY) {
      console.warn('尚未配置 DASHSCOPE_API_KEY，请复制 .env.example 为 .env 后填写。');
    }
  });
}

const entryUrl = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === entryUrl) start();

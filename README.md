# 百炼 WebRTC 纯语音测试客户端

这是一个面向协议联调的最小页面，只测试阿里云百炼 `multimodal-dialog` 的 WebRTC 全双工语音能力。

页面不包含模拟数据和视频功能：左侧用于开始/结束语音测试并显示服务端文本，右侧输出真实的媒体权限、SDP、ICE、PeerConnection、DataChannel 和服务端事件。

## 环境要求

- Node.js 20+
- 支持 WebRTC 的现代浏览器
- 百炼多模态交互开发套件中的已发布语音应用
- 同一业务空间下的 API Key、Workspace ID 和 App ID

## 配置

在项目目录执行：

```powershell
Copy-Item .env.example .env
notepad .env
```

填写：

```env
DASHSCOPE_API_KEY=sk-ws-your-api-key
BAILIAN_WORKSPACE_ID=llm-your-workspace-id
BAILIAN_APP_ID=app-your-app-id
BAILIAN_REGION=cn-beijing
BAILIAN_TTS_VOICE=longanhuan_v3.6
PORT=3000
ALLOWED_REGIONS=cn-beijing
```

API Key 仅由 Node 服务读取。浏览器只能获取非敏感的 Workspace ID、App ID、地域和可选音色，用于发送 `run-task`。`BAILIAN_TTS_VOICE` 必须匹配百炼应用里选择的 TTS 模型；例如 `qwen-audio-3.0-tts-flash` 的龙安欢音色是 `longanhuan_v3.6`，不是 `longanhuan`。本测试页未取得服务端音色配置时，默认使用 `longanhuan_v3.6`。

## 启动

```powershell
npm start
```

打开 [http://localhost:3000](http://localhost:3000)。页面顶部三项检查全部通过后，点击“开始语音测试”，并允许浏览器使用麦克风。

请通过 HTTP 地址打开页面，不要直接双击 `public/index.html`。远程部署时必须使用 HTTPS，否则浏览器会拒绝麦克风权限。

## 真实调用流程

1. 浏览器调用 `getUserMedia({ audio: true, video: false })`。
2. 创建无额外 ICE Server 的 `RTCPeerConnection`。
3. 创建 `oai-events` DataChannel。
4. 浏览器生成 Offer SDP，并发送给本地 `/api/webrtc/sdp`。
5. Node 服务端携带 `DASHSCOPE_API_KEY` 请求百炼 WebRTC 信令端点。
6. 浏览器设置 Answer SDP，等待 PeerConnection 和 DataChannel 就绪。
7. DataChannel 发送 `run-task`，上行固定为 `Audio`、`duplex`、16 kHz。
8. 浏览器播放服务端返回的音频轨道，并记录所有真实事件。

## 测试

```powershell
npm test
node --check server.js
node --check public/app.js
```

## 安全说明

- 不要将 `.env` 提交到版本库。
- 不要把长期 API Key 写进浏览器 JavaScript。
- 页面不会输出或返回 API Key 明文。
- 百炼 SDP 接口受浏览器 CORS 限制，因此必须由业务后端代理。

## 官方文档

- [通过 WebRTC 使用多模态交互套件实现实时通话](https://help.aliyun.com/zh/model-studio/best-practice-webrtc-multimodal-dialog)
- [获取与配置 API Key](https://help.aliyun.com/zh/model-studio/get-api-key/)
- [应用创建](https://help.aliyun.com/zh/model-studio/multimodal-app-creation)

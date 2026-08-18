import { getServerEventName, getTranscriptUpdate } from './protocol.js?v=1';

const DEFAULT_TTS_VOICE = 'longanhuan_v3.6';

const elements = {
  serverState: document.querySelector('#serverState'),
  serverStateText: document.querySelector('#serverStateText'),
  apiKeyCheck: document.querySelector('#apiKeyCheck'),
  workspaceCheck: document.querySelector('#workspaceCheck'),
  appCheck: document.querySelector('#appCheck'),
  sessionBadge: document.querySelector('#sessionBadge'),
  microphoneIcon: document.querySelector('#microphoneIcon'),
  callHeadline: document.querySelector('#callHeadline'),
  callDetail: document.querySelector('#callDetail'),
  audioLevel: document.querySelector('#audioLevel'),
  dialogState: document.querySelector('#dialogState'),
  downlinkState: document.querySelector('#downlinkState'),
  protocolError: document.querySelector('#protocolError'),
  startButton: document.querySelector('#startButton'),
  muteButton: document.querySelector('#muteButton'),
  remoteAudio: document.querySelector('#remoteAudio'),
  transcript: document.querySelector('#transcript'),
  emptyTranscript: document.querySelector('#emptyTranscript'),
  logList: document.querySelector('#logList'),
  logCount: document.querySelector('#logCount'),
  clearLogsButton: document.querySelector('#clearLogsButton'),
};

const state = {
  phase: 'loading',
  config: null,
  pc: null,
  localStream: null,
  remoteStream: null,
  channels: new Set(),
  startSent: false,
  taskId: null,
  dialogId: null,
  heartbeatTimer: null,
  remoteStatsTimer: null,
  lastRemoteBytes: 0,
  speechFinishedAt: null,
  muted: false,
  audioContext: null,
  meterFrame: null,
  logCount: 0,
  generation: 0,
  activeTranscriptNodes: { user: null, assistant: null },
};

const phaseText = {
  idle: ['未连接', '等待开始测试', '点击“开始语音测试”并允许麦克风权限'],
  permission: ['准备中', '正在请求麦克风', '请在浏览器权限提示中选择允许'],
  signaling: ['信令中', '正在交换 SDP', '通过本地服务端连接百炼 WebRTC 端点'],
  connecting: ['连接中', '正在建立 WebRTC', '等待媒体和 DataChannel 就绪'],
  connected: ['已连接', '全双工语音已连接', '现在可以直接对着麦克风说话'],
  ending: ['结束中', '正在释放连接', '正在关闭媒体轨道和 DataChannel'],
  error: ['连接失败', '测试未能建立', '请根据右侧错误日志排查'],
};

function timestamp() {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

function appendLog(level, source, title, detail = '', payload = null) {
  const empty = elements.logList.querySelector('.log-empty');
  if (empty) empty.remove();

  state.logCount += 1;
  elements.logCount.textContent = `${state.logCount} 条`;

  const entry = document.createElement('div');
  entry.className = 'log-entry';
  entry.dataset.level = level;
  entry.innerHTML = '<time></time><span class="log-source"></span><div class="log-message"><strong></strong><p></p></div>';
  entry.querySelector('time').textContent = timestamp();
  entry.querySelector('.log-source').textContent = source;
  entry.querySelector('strong').textContent = title;
  const detailNode = entry.querySelector('p');
  detailNode.textContent = detail;
  detailNode.hidden = !detail;

  if (payload != null) {
    const pre = document.createElement('pre');
    const value = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
    pre.textContent = value.length > 12_000 ? `${value.slice(0, 12_000)}\n…内容已截断` : value;
    entry.querySelector('.log-message').append(pre);
  }

  elements.logList.append(entry);
  while (elements.logList.children.length > 200) elements.logList.firstElementChild.remove();
  elements.logList.scrollTop = elements.logList.scrollHeight;
}

function clearLogs() {
  state.logCount = 0;
  elements.logCount.textContent = '0 条';
  elements.logList.replaceChildren();
  const empty = document.createElement('p');
  empty.className = 'log-empty';
  empty.textContent = '等待 WebRTC 事件';
  elements.logList.append(empty);
}

function maskId(value) {
  if (!value) return '未配置';
  if (value.length <= 14) return value;
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

function setConfigItem(element, ready, value) {
  element.dataset.state = ready ? 'ready' : 'error';
  element.querySelector('strong').textContent = ready ? value : '未配置';
}

function isSessionActive() {
  return ['permission', 'signaling', 'connecting', 'connected', 'ending'].includes(state.phase);
}

function setPhase(phase) {
  state.phase = phase;
  const [badge, headline, detail] = phaseText[phase];
  elements.sessionBadge.textContent = badge;
  elements.sessionBadge.dataset.state = phase === 'permission' || phase === 'signaling' || phase === 'connecting' ? 'connecting' : phase;
  elements.callHeadline.textContent = headline;
  elements.callDetail.textContent = detail;

  const active = isSessionActive();
  elements.startButton.textContent = active ? '结束语音测试' : phase === 'error' ? '重新测试' : '开始语音测试';
  elements.startButton.dataset.action = active ? 'stop' : 'start';
  elements.startButton.disabled = !state.config?.ready || phase === 'ending';
  elements.muteButton.disabled = phase !== 'connected';
  elements.microphoneIcon.classList.toggle('is-live', phase === 'connected' && !state.muted);
  elements.microphoneIcon.classList.toggle('is-muted', state.muted);
}

function getDeviceId() {
  let id = localStorage.getItem('bailian-webrtc-device-id');
  if (!id) {
    id = crypto.randomUUID?.() || `web-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    localStorage.setItem('bailian-webrtc-device-id', id);
  }
  return id;
}

function createTaskId() {
  return (crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`).replaceAll('-', '').slice(0, 32);
}

function updateTranscript({ role, text, cumulative = false, finished = false }) {
  if (!text || typeof text !== 'string') return;
  elements.emptyTranscript.hidden = true;
  const current = state.activeTranscriptNodes[role];
  if (current) {
    current.querySelector('.message-text').textContent = cumulative
      ? text
      : current.querySelector('.message-text').textContent + text;
  } else {
    const message = document.createElement('div');
    message.className = `message ${role}`;
    message.innerHTML = '<span class="message-role"></span><span class="message-text"></span>';
    message.querySelector('.message-role').textContent = role === 'assistant' ? 'AI' : 'YOU';
    message.querySelector('.message-text').textContent = text;
    elements.transcript.append(message);
    state.activeTranscriptNodes[role] = message;
  }
  if (finished) state.activeTranscriptNodes[role] = null;
  elements.transcript.scrollTop = elements.transcript.scrollHeight;
}

function applyServerState(event) {
  const output = event?.payload?.output || event?.output || {};
  if (output.event !== 'DialogStateChanged') return;
  const labels = { Listening: '聆听中', Thinking: '思考中', Responding: '回复中' };
  elements.dialogState.textContent = `对话状态：${labels[output.state] || output.state}`;
  elements.dialogState.classList.add('is-ready');
}

function getOpenChannel() {
  return [...state.channels].find((channel) => channel.readyState === 'open') || null;
}

function sendDirective(directive) {
  const channel = getOpenChannel();
  if (!channel || !state.taskId) return false;
  const input = { directive };
  if (state.dialogId) input.dialog_id = state.dialogId;
  const message = {
    header: {
      streaming: 'duplex',
      action: 'continue-task',
      task_id: state.taskId,
    },
    payload: { input },
  };
  channel.send(JSON.stringify(message));
  appendLog('send', 'SEND', directive, state.dialogId ? `dialog_id: ${state.dialogId}` : '', message);
  return true;
}

function startHeartbeat() {
  clearInterval(state.heartbeatTimer);
  state.heartbeatTimer = setInterval(() => sendDirective('HeartBeat'), 30_000);
}

function applyProtocolEvent(event) {
  const output = event?.payload?.output || event?.output || {};
  if (output.dialog_id) state.dialogId = output.dialog_id;

  if (output.event === 'SpeechContent' && output.finished) {
    state.speechFinishedAt = performance.now();
  }

  if (output.event === 'RespondingStarted' && state.speechFinishedAt != null) {
    const latency = Math.round(performance.now() - state.speechFinishedAt);
    appendLog('success', 'LATENCY', 'AI 开始回复', `语音识别结束后 ${latency} ms`);
    state.speechFinishedAt = null;
  }

  if (output.event !== 'Error') return '';
  const name = output.error_name || 'UnknownError';
  const code = output.error_code ?? '未知错误码';
  const message = output.error_message || '服务端未返回错误说明';
  const summary = `${name} (${code})：${message}`;
  elements.protocolError.textContent = summary;
  elements.protocolError.hidden = false;
  elements.downlinkState.textContent = '远端音频：服务端报错';
  elements.downlinkState.className = 'is-error';
  return summary;
}

function handleServerMessage(data, channelLabel) {
  try {
    const event = JSON.parse(data);
    const type = getServerEventName(event);
    const protocolError = applyProtocolEvent(event);
    appendLog(/error|failed/i.test(type) ? 'error' : 'receive', 'RECV', type, protocolError || `DataChannel: ${channelLabel}`, event);
    const transcriptUpdate = getTranscriptUpdate(event);
    if (transcriptUpdate) updateTranscript(transcriptUpdate);
    applyServerState(event);
  } catch {
    appendLog('receive', 'RECV', 'raw-message', `DataChannel: ${channelLabel}`, String(data));
  }
}

function sendRunTask(channel) {
  if (state.startSent || channel.readyState !== 'open' || !state.config) return;
  const deviceId = getDeviceId();
  const ttsVoice = state.config.ttsVoice || DEFAULT_TTS_VOICE;
  state.taskId = createTaskId();
  const message = {
    payload: {
      input: {
        workspace_id: state.config.workspaceId,
        app_id: state.config.appId,
        directive: 'Start',
      },
      task_group: 'aigc',
      task: 'multimodal-generation',
      function: 'generation',
      model: 'multimodal-dialog',
      parameters: {
        client_info: {
          user_id: `web-user-${deviceId.slice(0, 8)}`,
          device: { uuid: deviceId },
        },
        upstream: {
          mode: 'duplex',
          sample_rate: '16000',
          type: 'Audio',
        },
        downstream: {
          voice: ttsVoice,
          sample_rate: 24000,
          audio_format: 'pcm',
          intermediate_text: 'transcript,dialog',
          incremental_response: true,
        },
      },
    },
    header: {
      streaming: 'duplex',
      action: 'run-task',
      task_id: state.taskId,
    },
  };

  channel.send(JSON.stringify(message));
  state.startSent = true;
  startHeartbeat();
  appendLog('send', 'SEND', 'run-task', `task_id: ${state.taskId}`, message);
}

function bindDataChannel(channel) {
  if (state.channels.has(channel)) return;
  state.channels.add(channel);
  appendLog('info', 'DC', 'DataChannel 创建', `${channel.label} · ${channel.readyState}`);

  channel.addEventListener('open', () => {
    appendLog('success', 'DC', 'DataChannel 已打开', channel.label);
    sendRunTask(channel);
  });
  channel.addEventListener('message', (event) => handleServerMessage(event.data, channel.label));
  channel.addEventListener('close', () => {
    state.channels.delete(channel);
    appendLog('info', 'DC', 'DataChannel 已关闭', channel.label);
  });
  channel.addEventListener('error', () => appendLog('error', 'DC', 'DataChannel 错误', channel.label));
  if (channel.readyState === 'open') sendRunTask(channel);
}

function attachPeerListeners(pc) {
  pc.addEventListener('connectionstatechange', () => {
    const value = pc.connectionState;
    appendLog(value === 'connected' ? 'success' : value === 'failed' ? 'error' : 'info', 'WEBRTC', 'connectionState', value);
    if (value === 'connected') setPhase('connected');
    if (value === 'failed') failSession(new Error('WebRTC connectionState 进入 failed'));
  });
  pc.addEventListener('iceconnectionstatechange', () => {
    appendLog(pc.iceConnectionState === 'failed' ? 'error' : 'info', 'ICE', 'iceConnectionState', pc.iceConnectionState);
  });
  pc.addEventListener('icegatheringstatechange', () => {
    appendLog('info', 'ICE', 'iceGatheringState', pc.iceGatheringState);
  });
  pc.addEventListener('signalingstatechange', () => {
    appendLog('info', 'SDP', 'signalingState', pc.signalingState);
  });
  pc.addEventListener('datachannel', (event) => {
    if (event.channel.label === 'txt' || event.channel.label === 'oai-events') bindDataChannel(event.channel);
    else appendLog('info', 'DC', '忽略未知 DataChannel', event.channel.label);
  });
  pc.addEventListener('track', (event) => {
    if (event.track.kind !== 'audio') return;
    if (event.streams[0]) {
      elements.remoteAudio.srcObject = event.streams[0];
    } else {
      state.remoteStream ||= new MediaStream();
      state.remoteStream.addTrack(event.track);
      elements.remoteAudio.srcObject = state.remoteStream;
    }
    elements.remoteAudio.muted = false;
    elements.remoteAudio.volume = 1;
    elements.downlinkState.textContent = '远端音频：音轨已建立，等待数据';
    elements.downlinkState.className = 'is-ready';
    elements.remoteAudio.play().then(() => {
      appendLog('success', 'AUDIO', '播放器已启动', '等待远端 RTP 音频数据');
    }).catch((error) => {
      elements.downlinkState.textContent = '远端音频：浏览器阻止播放';
      elements.downlinkState.className = 'is-error';
      appendLog('error', 'AUDIO', '远端音频自动播放失败', error.message);
    });
    appendLog('success', 'AUDIO', '收到远端音频轨道', `${event.track.label || 'audio'} · ${event.track.readyState}`);

    clearInterval(state.remoteStatsTimer);
    state.lastRemoteBytes = 0;
    state.remoteStatsTimer = setInterval(async () => {
      if (!state.pc || state.pc.connectionState === 'closed') return;
      try {
        const reports = await state.pc.getStats(event.track);
        for (const report of reports.values()) {
          if (report.type !== 'inbound-rtp' || report.kind !== 'audio') continue;
          const bytes = Number(report.bytesReceived || 0);
          if (bytes > state.lastRemoteBytes) {
            const received = bytes - state.lastRemoteBytes;
            const totalKb = (bytes / 1024).toFixed(1);
            elements.downlinkState.textContent = `远端音频：接收中 · ${totalKb} KB`;
            elements.downlinkState.className = 'is-ready';
            if (state.lastRemoteBytes === 0) appendLog('success', 'AUDIO', '收到首个远端音频包', `${received} bytes`);
          }
          state.lastRemoteBytes = bytes;
        }
      } catch (error) {
        appendLog('info', 'AUDIO', '无法读取远端音频统计', error.message);
        clearInterval(state.remoteStatsTimer);
        state.remoteStatsTimer = null;
      }
    }, 500);
  });
}

function startAudioMeter(stream) {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    state.audioContext = new AudioContextClass();
    const analyser = state.audioContext.createAnalyser();
    analyser.fftSize = 256;
    state.audioContext.createMediaStreamSource(stream).connect(analyser);
    const values = new Uint8Array(analyser.fftSize);
    const draw = () => {
      analyser.getByteTimeDomainData(values);
      let squareSum = 0;
      for (const value of values) squareSum += ((value - 128) / 128) ** 2;
      const level = Math.min(100, Math.sqrt(squareSum / values.length) * 260);
      elements.audioLevel.style.width = `${level}%`;
      state.meterFrame = requestAnimationFrame(draw);
    };
    draw();
  } catch (error) {
    appendLog('info', 'AUDIO', '输入电平不可用', error.message);
  }
}

async function exchangeSdp(sdp) {
  appendLog('send', 'HTTP', '发送 Offer SDP', `${new Blob([sdp]).size} bytes`);
  const response = await fetch('/api/webrtc/sdp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sdp }),
  });
  const text = await response.text();
  if (!response.ok) {
    let message = text;
    try {
      const body = JSON.parse(text);
      message = body.detail ? `${body.error}：${body.detail}` : body.error;
    } catch {
      // 保留原始响应。
    }
    throw new Error(message || `SDP 交换失败（HTTP ${response.status}）`);
  }
  appendLog('success', 'HTTP', '收到 Answer SDP', `${new Blob([text]).size} bytes · HTTP ${response.status}`);
  return text;
}

async function releaseResources() {
  clearInterval(state.heartbeatTimer);
  state.heartbeatTimer = null;
  clearInterval(state.remoteStatsTimer);
  state.remoteStatsTimer = null;
  state.lastRemoteBytes = 0;
  cancelAnimationFrame(state.meterFrame);
  state.meterFrame = null;
  elements.audioLevel.style.width = '0%';

  for (const channel of state.channels) {
    try { channel.close(); } catch { /* 已关闭 */ }
  }
  state.channels.clear();

  state.localStream?.getTracks().forEach((track) => track.stop());
  state.localStream = null;
  state.remoteStream = null;
  elements.remoteAudio.srcObject = null;

  if (state.pc) state.pc.close();
  state.pc = null;
  if (state.audioContext) await state.audioContext.close().catch(() => {});
  state.audioContext = null;
  state.startSent = false;
  state.taskId = null;
  state.dialogId = null;
  state.speechFinishedAt = null;
  state.muted = false;
  state.activeTranscriptNodes = { user: null, assistant: null };
  elements.dialogState.textContent = '对话状态：等待启动';
  elements.dialogState.className = '';
  elements.downlinkState.textContent = '远端音频：等待接收';
  elements.downlinkState.className = '';
  elements.protocolError.textContent = '';
  elements.protocolError.hidden = true;
  elements.muteButton.classList.remove('is-muted');
  elements.muteButton.textContent = '麦克风静音';
}

async function endSession() {
  if (!isSessionActive() && state.phase !== 'error') return;
  state.generation += 1;
  setPhase('ending');
  appendLog('info', 'CLIENT', '用户结束测试', '开始释放 WebRTC 资源');
  await releaseResources();
  setPhase('idle');
  appendLog('success', 'CLIENT', '资源已释放', '麦克风、PeerConnection 和 DataChannel 已关闭');
}

async function failSession(error) {
  if (state.phase === 'error' || state.phase === 'ending' || state.phase === 'idle') return;
  state.generation += 1;
  appendLog('error', 'ERROR', '会话失败', error.message || String(error));
  await releaseResources();
  setPhase('error');
}

async function startSession() {
  if (!state.config?.ready || isSessionActive()) return;
  await releaseResources();
  const generation = ++state.generation;
  elements.transcript.querySelectorAll('.message').forEach((item) => item.remove());
  state.activeTranscriptNodes = { user: null, assistant: null };
  elements.emptyTranscript.hidden = false;

  try {
    setPhase('permission');
    appendLog('info', 'MEDIA', '请求麦克风权限', 'audio only · echoCancellation · noiseSuppression');
    state.localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
      video: false,
    });
    if (generation !== state.generation) return;
    const audioTrack = state.localStream.getAudioTracks()[0];
    appendLog('success', 'MEDIA', '麦克风已就绪', audioTrack?.label || 'audio track');
    startAudioMeter(state.localStream);

    state.pc = new RTCPeerConnection({ iceServers: [] });
    attachPeerListeners(state.pc);
    appendLog('success', 'WEBRTC', 'RTCPeerConnection 已创建', 'ICE-lite · iceServers: []');
    state.localStream.getTracks().forEach((track) => state.pc.addTrack(track, state.localStream));
    appendLog('success', 'MEDIA', '本地音频轨道已添加', `${state.localStream.getAudioTracks().length} track`);

    const channel = state.pc.createDataChannel('oai-events', { ordered: true });
    bindDataChannel(channel);

    setPhase('signaling');
    const offer = await state.pc.createOffer();
    await state.pc.setLocalDescription(offer);
    appendLog('success', 'SDP', 'Offer SDP 已生成', `${state.pc.localDescription.sdp.length} characters`);
    if (generation !== state.generation) return;

    const answerSdp = await exchangeSdp(state.pc.localDescription.sdp);
    if (generation !== state.generation) return;
    await state.pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
    appendLog('success', 'SDP', 'Answer SDP 已设置', '等待 WebRTC 进入 connected');
    setPhase('connecting');
  } catch (error) {
    if (generation === state.generation) await failSession(error);
  }
}

function toggleMute() {
  if (!state.localStream || state.phase !== 'connected') return;
  state.muted = !state.muted;
  state.localStream.getAudioTracks().forEach((track) => { track.enabled = !state.muted; });
  elements.muteButton.classList.toggle('is-muted', state.muted);
  elements.muteButton.textContent = state.muted ? '取消静音' : '麦克风静音';
  elements.microphoneIcon.classList.toggle('is-live', !state.muted);
  elements.microphoneIcon.classList.toggle('is-muted', state.muted);
  appendLog('info', 'MEDIA', state.muted ? '麦克风已静音' : '麦克风已恢复', '本地音频轨道 enabled 状态已更新');
}

async function loadServerConfig() {
  clearLogs();
  try {
    const response = await fetch('/api/health', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = await response.json();
    state.config = { ...result.config, ready: result.ready, missing: result.missing || [] };

    setConfigItem(elements.apiKeyCheck, result.config.apiKeyConfigured, result.config.apiKeyConfigured ? '已安全配置' : '未配置');
    setConfigItem(elements.workspaceCheck, Boolean(result.config.workspaceId), maskId(result.config.workspaceId));
    setConfigItem(elements.appCheck, Boolean(result.config.appId), maskId(result.config.appId));

    elements.serverState.dataset.state = result.ready ? 'ready' : 'error';
    elements.serverStateText.textContent = result.ready ? `服务端已就绪 · ${result.config.region}` : `缺少配置：${result.missing.join(', ')}`;
    const voiceDetail = `TTS 音色: ${result.config.ttsVoice || DEFAULT_TTS_VOICE}`;
    appendLog(result.ready ? 'success' : 'error', 'CONFIG', result.ready ? '服务端配置完整' : '服务端配置不完整', result.ready ? `${result.config.region} · ${voiceDetail}` : result.missing.join(', '));
    setPhase('idle');
  } catch (error) {
    state.config = { ready: false };
    elements.serverState.dataset.state = 'error';
    elements.serverStateText.textContent = '无法连接本地服务端';
    setConfigItem(elements.apiKeyCheck, false, '未配置');
    setConfigItem(elements.workspaceCheck, false, '未配置');
    setConfigItem(elements.appCheck, false, '未配置');
    appendLog('error', 'CONFIG', '读取服务端配置失败', error.message);
    setPhase('idle');
  }
}

elements.startButton.addEventListener('click', () => {
  if (isSessionActive()) endSession();
  else startSession();
});
elements.muteButton.addEventListener('click', toggleMute);
elements.clearLogsButton.addEventListener('click', clearLogs);
window.addEventListener('beforeunload', () => {
  state.localStream?.getTracks().forEach((track) => track.stop());
  state.pc?.close();
});

loadServerConfig();

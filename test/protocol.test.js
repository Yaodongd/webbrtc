import test from 'node:test';
import assert from 'node:assert/strict';
import { getServerEventName, getTranscriptUpdate } from '../public/protocol.js';

test('SpeechContent 被识别为用户累积转写', () => {
  const event = {
    type: 'result-generated',
    header: { event: 'result-generated' },
    payload: { output: { event: 'SpeechContent', text: '请介绍一下你自己', finished: true } },
  };
  assert.equal(getServerEventName(event), 'SpeechContent');
  assert.deepEqual(getTranscriptUpdate(event), {
    role: 'user', text: '请介绍一下你自己', cumulative: true, finished: true,
  });
});

test('RespondingContent 被识别为模型累积回复', () => {
  const event = {
    header: { event: 'result-generated' },
    payload: { output: { event: 'RespondingContent', text: '你好，我是语音助手。', spoken: '你好。', finished: false } },
  };
  assert.equal(getServerEventName(event), 'RespondingContent');
  assert.deepEqual(getTranscriptUpdate(event), {
    role: 'assistant', text: '你好，我是语音助手。', cumulative: true, finished: false,
  });
});

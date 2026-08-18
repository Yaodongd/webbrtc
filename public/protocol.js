export function getServerEventName(event) {
  const output = event?.payload?.output || event?.output || {};
  return output.event || event?.type || event?.header?.action || event?.header?.event || 'server-event';
}

export function getTranscriptUpdate(event) {
  const output = event?.payload?.output || event?.output || {};
  const eventName = output.event || '';

  if (eventName === 'SpeechContent') {
    return {
      role: 'user',
      text: output.text || '',
      cumulative: true,
      finished: Boolean(output.finished),
    };
  }

  if (eventName === 'RespondingContent') {
    return {
      role: 'assistant',
      text: output.text || output.spoken || '',
      cumulative: true,
      finished: Boolean(output.finished),
    };
  }

  if (output.sentence?.text) {
    return {
      role: 'user',
      text: output.sentence.text,
      cumulative: true,
      finished: Boolean(output.sentence.sentence_end),
    };
  }

  const text = event?.delta || event?.text || event?.payload?.text || output.text || output.transcript || '';
  if (!text || typeof text !== 'string') return null;
  const type = getServerEventName(event).toLowerCase();
  return {
    role: /speech|input|user|recognition|transcript/.test(type) && !/responding|response|assistant/.test(type) ? 'user' : 'assistant',
    text,
    cumulative: !/delta/.test(type),
    finished: /done|completed|finish/.test(type),
  };
}

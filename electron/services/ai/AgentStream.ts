export type StreamSink = { text: (s: string) => void; heartbeat: () => void };
type Item = Record<string, unknown>;
export function object(value: unknown): Item {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('잘못된 스트림 응답입니다.');
  return value as Item;
}
export function string(value: unknown) {
  return typeof value === 'string' ? value : '';
}

async function* events(response: Response, sink: StreamSink) {
  if (!response.body) throw new Error('응답 스트림이 비어 있습니다.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '',
    data: string[] = [],
    total = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        pending += decoder.decode() + '\n\n';
      } else {
        total += chunk.value.length;
        if (total > 16 * 1024 * 1024) throw new Error('응답 스트림이 너무 큽니다.');
        sink.heartbeat();
        pending += decoder.decode(chunk.value, { stream: true });
      }
      let at;
      while ((at = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, at).replace(/\r$/, '');
        pending = pending.slice(at + 1);
        if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        else if (!line && data.length) {
          const body = data.join('\n');
          data = [];
          if (!body.trim()) continue;
          if (body.trim() === '[DONE]') {
            yield null;
            return;
          }
          let entry: Item;
          try {
            entry = object(JSON.parse(body));
          } catch {
            throw new Error('스트림 응답을 읽지 못했습니다.');
          }
          if (entry.error || entry.type === 'error')
            throw new Error('제공자가 응답 전송 중 오류를 반환했습니다.');
          yield entry;
        }
      }
      if (chunk.done) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function openAiStream(response: Response, sink: StreamSink) {
  let content = '',
    reasoning = '',
    finish = '',
    usage: unknown,
    done = false;
  const calls = new Map<number, { id: string; function: { name: string; arguments: string } }>();
  const details: unknown[] = [];
  for await (const event of events(response, sink)) {
    if (event === null) {
      done = true;
      break;
    }
    if (event.usage) usage = event.usage;
    if (!Array.isArray(event.choices) || !event.choices.length) continue;
    const choice = object(event.choices[0]);
    if (choice.index !== undefined && choice.index !== 0) continue;
    const delta = object(choice.delta ?? {});
    if (delta.refusal) throw new Error('모델이 요청을 거절했습니다.');
    const text = string(delta.content);
    if (text) {
      content += text;
      sink.text(text);
    }
    reasoning += string(delta.reasoning_content);
    if (Array.isArray(delta.reasoning_details)) details.push(...delta.reasoning_details);
    if (Array.isArray(delta.tool_calls))
      for (const raw of delta.tool_calls) {
        const call = object(raw),
          i = call.index;
        if (typeof i !== 'number' || !Number.isSafeInteger(i) || i < 0)
          throw new Error('도구 호출 순서가 올바르지 않습니다.');
        const fn = object(call.function ?? {});
        const item = calls.get(i) ?? { id: '', function: { name: '', arguments: '' } };
        item.id += string(call.id);
        item.function.name += string(fn.name);
        item.function.arguments += string(fn.arguments);
        calls.set(i, item);
      }
    finish = string(choice.finish_reason) || finish;
  }
  if (!done || !finish) throw new Error('응답 전송이 중단되었습니다. 사용량이 청구될 수 있습니다.');
  const tools = [...calls].sort(([a], [b]) => a - b).map(([, v]) => v);
  if (tools.some((t) => !t.function.name || !t.function.arguments))
    throw new Error('도구 호출이 완성되지 않았습니다.');
  return {
    choices: [
      {
        finish_reason: finish,
        message: {
          content,
          tool_calls: tools,
          reasoning_content: reasoning,
          reasoning_details: details.length ? details : undefined,
        },
      },
    ],
    usage,
  };
}
export async function googleStream(response: Response, sink: StreamSink) {
  const parts: Item[] = [];
  let finishReason = '',
    usageMetadata: unknown;
  for await (const event of events(response, sink)) {
    if (!event) break;
    if (event.usageMetadata) usageMetadata = event.usageMetadata;
    if (!Array.isArray(event.candidates) || !event.candidates.length) continue;
    const first = object(event.candidates[0]);
    finishReason = string(first.finishReason) || finishReason;
    const chunk = object(first.content ?? {}).parts;
    if (!Array.isArray(chunk)) continue;
    for (const raw of chunk) {
      const part = object(raw);
      if (!part.thought && part.text) sink.text(string(part.text));
      if (part.functionCall) {
        const fn = object(part.functionCall);
        if (!fn.name || fn.partialArgs || fn.willContinue)
          throw new Error('완성되지 않은 도구 호출입니다.');
      }
      const last = parts.at(-1);
      if (
        last &&
        typeof last.text === 'string' &&
        typeof part.text === 'string' &&
        !last.thoughtSignature &&
        !last.thought_signature &&
        !last.thought &&
        !part.thought
      ) {
        parts[parts.length - 1] = { ...part, text: last.text + part.text };
      } else parts.push(part);
    }
  }
  if (!finishReason) throw new Error('Google 응답이 중단되었습니다. 사용량이 청구될 수 있습니다.');
  return { candidates: [{ content: { parts }, finishReason }], usageMetadata };
}

export async function anthropicStream(response: Response, sink: StreamSink) {
  const content: Item[] = [],
    usage: Item = {};
  const open = new Map<number, string>();
  let stop = '',
    done = false;
  for await (const evt of events(response, sink)) {
    if (!evt) break;
    if (evt.type === 'message_start') Object.assign(usage, object(evt.message).usage);
    if (evt.type === 'message_delta') {
      Object.assign(usage, evt.usage);
      stop = string(object(evt.delta).stop_reason) || stop;
    }
    if (evt.type === 'message_stop') {
      done = true;
      break;
    }
    if (!string(evt.type).startsWith('content_block_')) continue;
    const i = evt.index;
    if (typeof i !== 'number' || !Number.isSafeInteger(i) || i < 0 || i > content.length)
      throw new Error('Claude 응답 순서가 올바르지 않습니다.');
    if (evt.type === 'content_block_start') {
      if (i !== content.length) throw new Error('중복된 Claude 응답입니다.');
      const item = object(evt.content_block);
      content.push(item);
      open.set(i, '');
      if (item.type === 'text') sink.text(string(item.text));
      continue;
    }
    if (!open.has(i)) throw new Error('Claude 응답의 일부가 누락되었습니다.');
    const item = content[i];
    if (evt.type === 'content_block_stop') {
      const json = open.get(i);
      if (json) {
        try {
          item.input = object(JSON.parse(json));
        } catch {
          throw new Error('Claude 도구 인자가 완성되지 않았습니다.');
        }
      }
      open.delete(i);
    } else if (evt.type === 'content_block_delta') {
      const delta = object(evt.delta);
      switch (delta.type) {
        case 'text_delta':
          item.text = string(item.text) + string(delta.text);
          if (item.type === 'text') sink.text(string(delta.text));
          break;
        case 'input_json_delta':
          open.set(i, open.get(i) + string(delta.partial_json));
          break;
        case 'thinking_delta':
          item.thinking = string(item.thinking) + string(delta.thinking);
          break;
        case 'signature_delta':
          item.signature = string(item.signature) + string(delta.signature);
          break;
      }
    }
  }
  if (!done || !stop || open.size)
    throw new Error('Claude 응답이 중단되었습니다. 사용량이 청구될 수 있습니다.');
  return { content, usage, stop_reason: stop };
}

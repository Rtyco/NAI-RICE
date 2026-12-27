import { it, expect } from 'vitest';
import { openAiStream } from '../../electron/services/ai/AgentStream';
function events(...values: unknown[]) {
  const bytes = new TextEncoder().encode(
    ': hi\r\n\r\n' +
      values.map((v) => 'data: ' + (v === '[DONE]' ? v : JSON.stringify(v)) + '\r\n\r\n').join(''),
  );
  return new Response(
    new ReadableStream({
      start(c) {
        for (const b of bytes) c.enqueue(new Uint8Array([b]));
        c.close();
      },
    }),
  );
}
function capture() {
  let text = '';
  return {
    heartbeat: () => undefined,
    text: (s: string) => {
      text += s;
    },
    read: () => text,
  };
}
it('merges split UTF8, indexed tool arguments and terminal usage', async () => {
  const sink = capture();
  const result = await openAiStream(
    events(
      {
        choices: [
          {
            delta: {
              content: '가',
              reasoning_content: 'hidden',
              tool_calls: [{ index: 0, id: 'a', function: { name: 'one', arguments: '{' } }],
            },
          },
        ],
      },
      {
        choices: [
          {
            delta: {
              content: '나',
              tool_calls: [
                { index: 1, id: 'b', function: { name: 'two', arguments: '{}' } },
                { index: 0, function: { arguments: '}' } },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
      },
      { choices: [], usage: { completion_tokens: 13 } },
      '[DONE]',
    ),
    sink,
  );
  expect(sink.read()).toEqual('가나');
  expect(result.choices[0].message.tool_calls.map((t) => t.function.arguments)).toEqual([
    '{}',
    '{}',
  ]);
  expect(result.usage).toEqual({ completion_tokens: 13 });
});
it('rejects missing terminator and errors after partial tool output', async () => {
  const first = { choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] };
  await expect(openAiStream(events(first), capture())).rejects.toThrow();
  await expect(
    openAiStream(events(first, { error: { message: 'failed' } }, '[DONE]'), capture()),
  ).rejects.toThrow();
});

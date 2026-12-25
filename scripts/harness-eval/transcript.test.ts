import { callLines, parseTranscript } from './transcript';

const stream = (...events: object[]) => events.map((event) => JSON.stringify(event)).join('\n');

const toolUse = (name: string, input: object, parent: string | null = null) => ({
  type: 'assistant',
  parent_tool_use_id: parent,
  message: { content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', name, input }] },
});

describe('parseTranscript', () => {
  it('reads the calls, the answer and the cost', () => {
    const transcript = parseTranscript(
      stream(
        { type: 'system', subtype: 'init', model: 'model-under-test' },
        toolUse('Bash', { command: 'git status' }),
        toolUse('Read', { file_path: 'a.ts' }, 'toolu_1'),
        { type: 'result', is_error: false, num_turns: 2, total_cost_usd: 0.25, result: 'Done.' },
      ),
    );
    expect(transcript).toMatchObject({ answer: 'Done.', turns: 2, costUsd: 0.25, model: 'model-under-test', failure: null });
    expect(callLines(transcript.calls)).toBe('Bash: git status\nsubagent Read: {"file_path":"a.ts"}');
  });

  it('reports a run that was stopped before it answered', () => {
    expect(parseTranscript(stream(toolUse('Bash', { command: 'sleep 900' }))).failure).toBe('claude stopped before it answered');
  });

  it('tells a usage limit in the middle of the work from an agent that failed the task', () => {
    const limited = parseTranscript(stream(toolUse('Bash', { command: 'ls' }), { type: 'result', is_error: true, result: 'usage limit reached' }));
    expect(limited).toMatchObject({ failure: 'claude failed: usage limit reached', serviceFailed: true });
    expect(parseTranscript(stream(toolUse('Bash', { command: 'sleep 900' }))).serviceFailed).toBe(false);
  });

  it('skips lines that are not JSON', () => {
    expect(parseTranscript('warning: noise\n{"type":"result","result":"ok","num_turns":1}').answer).toBe('ok');
  });
});

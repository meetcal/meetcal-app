const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export type ToolCall = { name: string; input: string; fromSubagent: boolean };
export type Transcript = {
  calls: ToolCall[];
  answer: string;
  structured: string | null;
  turns: number;
  costUsd: number;
  model: string;
  failure: string | null;
  serviceFailed: boolean;
};

const parseLine = (line: string): unknown => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

const contentOf = (event: Record<string, unknown>): unknown[] => {
  const content = isRecord(event.message) ? event.message.content : undefined;
  return Array.isArray(content) ? content : [];
};

const commandText = (input: unknown): string => (isRecord(input) && typeof input.command === 'string' ? input.command : JSON.stringify(input));

const callsIn = (event: Record<string, unknown>): ToolCall[] =>
  contentOf(event).flatMap((part) =>
    isRecord(part) && part.type === 'tool_use' && typeof part.name === 'string'
      ? [{ name: part.name, input: commandText(part.input), fromSubagent: typeof event.parent_tool_use_id === 'string' }]
      : [],
  );

const numberOr = (value: unknown, fallback: number) => (typeof value === 'number' ? value : fallback);

export const parseTranscript = (stream: string): Transcript => {
  const transcript: Transcript = { calls: [], answer: '', structured: null, turns: 0, costUsd: 0, model: 'unknown', failure: 'claude stopped before it answered', serviceFailed: false };
  for (const line of stream.split('\n')) {
    const event = parseLine(line);
    if (!isRecord(event)) continue;
    if (event.type === 'system' && event.subtype === 'init' && typeof event.model === 'string') transcript.model = event.model;
    if (event.type === 'assistant') transcript.calls.push(...callsIn(event));
    if (event.type !== 'result') continue;
    transcript.turns = numberOr(event.num_turns, 0);
    transcript.costUsd = numberOr(event.total_cost_usd, 0);
    transcript.answer = typeof event.result === 'string' ? event.result : '';
    transcript.structured = isRecord(event.structured_output) ? JSON.stringify(event.structured_output) : null;
    transcript.serviceFailed = event.is_error === true;
    transcript.failure = transcript.serviceFailed ? `claude failed: ${transcript.answer.slice(0, 200)}` : null;
  }
  if (transcript.calls.length === 0 && transcript.failure !== null) transcript.serviceFailed = true;
  return transcript;
};

export const callLines = (calls: readonly ToolCall[]): string =>
  calls.map((call) => `${call.fromSubagent ? 'subagent ' : ''}${call.name}: ${call.input}`).join('\n');

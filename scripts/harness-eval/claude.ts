import { closeSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as Effect from 'effect/Effect';

import { processTree, signalProcesses } from '../check/process-tree';
import { isRunning, spawnCommand } from '../effects/child-process';
import { attempt } from '../effects/script-error';
import { parseTranscript, type Transcript } from './transcript';

const AGENT_TOOLS = 'Bash,Read,Edit,Write,Task,TaskStop,Skill,Monitor';
const NO_CONNECTORS = '{"mcpServers":{}}';

type ClaudeSettings = { model: string; effort: string | null; tools?: string; systemPromptFile?: string; extraArgs?: readonly string[] };
type ClaudeRequest = ClaudeSettings & { prompt: string; cwd: string; env: NodeJS.ProcessEnv; output: string; timeoutMinutes: number };

const claudeArgs = ({ prompt, model, effort, tools = AGENT_TOOLS, systemPromptFile, extraArgs = [] }: ClaudeRequest): string[] => [
  '-p',
  prompt,
  '--model',
  model,
  ...(effort === null ? [] : ['--effort', effort]),
  '--output-format',
  'stream-json',
  '--verbose',
  '--no-session-persistence',
  '--setting-sources',
  'project',
  '--strict-mcp-config',
  '--mcp-config',
  NO_CONNECTORS,
  '--permission-mode',
  'dontAsk',
  '--tools',
  tools,
  ...(tools === '' ? [] : ['--allowedTools', tools]),
  ...(systemPromptFile === undefined ? [] : ['--append-system-prompt-file', systemPromptFile]),
  ...extraArgs,
];

export const runClaude = Effect.fnUntraced(function* (request: ClaudeRequest) {
  const output = yield* Effect.acquireRelease(
    attempt(() => openSync(request.output, 'w')),
    (descriptor) => Effect.sync(() => closeSync(descriptor)),
  );
  const { exitStatus } = yield* Effect.acquireRelease(
    spawnCommand('claude', claudeArgs(request), { cwd: request.cwd, env: request.env, stdio: ['ignore', output, output] }),
    ({ child }) =>
      Effect.sync(() => {
        if (child.pid !== undefined && isRunning(child)) signalProcesses(processTree(child.pid), 'SIGKILL');
      }),
  );
  yield* exitStatus.pipe(Effect.timeoutOption(request.timeoutMinutes * 60_000));
  const transcript: Transcript = parseTranscript(yield* attempt(() => readFileSync(request.output, 'utf8')));
  return transcript;
}, Effect.scoped);

export const transcriptPath = (directory: string) => join(directory, 'transcript.jsonl');

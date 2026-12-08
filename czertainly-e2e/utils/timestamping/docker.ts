/**
 * docker — the docker CLI wrapper of the timestamping block; `dockerAvailable()` lets a test skip without a daemon.
 */
import { execFileSync } from 'child_process';
import { settings } from '../regression/run/settings';
import { timestampingConfig } from './config';

export const DOCKER = '@docker';

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export function docker(args: string[], env: NodeJS.ProcessEnv = process.env): CommandResult {
  try {
    const stdout = execFileSync(settings(env).toolBin('docker'), args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { stdout, stderr: '', exitCode: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; status?: number };
    return { stdout: failure.stdout ?? '', stderr: failure.stderr ?? String(error), exitCode: failure.status ?? 1 };
  }
}

export function containerState(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const result = docker([
    'inspect',
    '-f',
    '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}',
    name,
  ], env);
  return result.exitCode === 0 ? result.stdout.trim() : 'missing';
}

export function containerImageId(name: string): string {
  const result = docker(['inspect', '-f', '{{.Image}}', name]);
  return result.exitCode === 0 ? result.stdout.trim() : '';
}

export function cryptographyProviderContainer(_cryptoProvider?: string): string {
  return timestampingConfig().containers.cryptographyProvider;
}

export function dockerAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return docker(['version', '--format', '{{.Server.Version}}'], env).exitCode === 0;
}

/** Throws when docker fails: a container that did not stop or start is a red test, never a silent green. */
export function stopContainer(name: string, env: NodeJS.ProcessEnv = process.env): void {
  const r = docker(['stop', name], env);
  if (r.exitCode !== 0) throw new Error(`docker stop ${name} failed (exit ${r.exitCode}): ${r.stderr.trim().slice(0, 300)}`);
}

export function startContainer(name: string, env: NodeJS.ProcessEnv = process.env): void {
  const r = docker(['start', name], env);
  if (r.exitCode !== 0) throw new Error(`docker start ${name} failed (exit ${r.exitCode}): ${r.stderr.trim().slice(0, 300)}`);
}

export interface QueueInfo {
  name: string;
  messages: number;
  consumers: number;
}

/** Queue depth and consumer count from RabbitMQ: the signal that Core subscribed to the time-quality exchange. */
export function listQueues(filter?: RegExp, env: NodeJS.ProcessEnv = process.env): QueueInfo[] {
  const result = docker(['exec', timestampingConfig(env).containers.rabbitmq, 'rabbitmqctl', 'list_queues', 'name', 'messages', 'consumers'], env);
  if (result.exitCode !== 0) return [];
  return parseQueues(result.stdout, filter);
}

/** `rabbitmqctl list_queues name messages consumers` output → queues; header and info lines are dropped. */
export function parseQueues(stdout: string, filter?: RegExp): QueueInfo[] {
  return stdout
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length === 3 && /^\d+$/.test(parts[1]) && /^\d+$/.test(parts[2]))
    .map((parts) => ({ name: parts[0], messages: Number(parts[1]), consumers: Number(parts[2]) }))
    .filter((queue) => !filter || filter.test(queue.name));
}

export async function waitForContainerState(
  name: string,
  expected: string[],
  timeoutMs: number,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let state = containerState(name);
  while (Date.now() < deadline && !expected.includes(state)) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    state = containerState(name);
  }
  return state;
}

export async function waitFor<T>(
  probe: () => Promise<T> | T,
  accept: (value: T) => boolean,
  timeoutMs: number,
  intervalMs = 2000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let value = await probe();
  while (Date.now() < deadline && !accept(value)) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    value = await probe();
  }
  return value;
}

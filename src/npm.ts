import { execFile, spawn } from 'node:child_process';
import { basename, isAbsolute, join } from 'node:path';

const windows = process.platform === 'win32';
const systemDirectory = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32');
// Leave part of the five-second lookup budget for process-tree shutdown.
export const captureTimeout = 4_700;

export class NpmInterruptedError extends Error {
  constructor() {
    super('Operation cancelled.');
  }
}

export function withNpmConfig(config: Record<string, string>): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (Object.hasOwn(config, key.toLowerCase())) delete env[key];
  }
  return { ...env, ...config };
}

function npmCommand(args: string[]): [string, string[]] {
  const npm = process.env['npm_execpath'];
  if (npm && isAbsolute(npm) && basename(npm) === 'npm-cli.js') {
    return [process.execPath, [npm, ...args]];
  }
  if (!windows) return ['npm', args];

  // The fallback batch file only receives fixed tokens and validated package specs.
  if (args.some((arg) => arg !== '@minahasa.js:registry' && !/^[\w@/.+=-]+$/.test(arg))) {
    throw new Error('Invalid argument for npm.cmd.');
  }
  return [join(systemDirectory, 'cmd.exe'), ['/d', '/c', 'npm.cmd', ...args]];
}

function run(
  [file, args]: [string, string[]],
  cwd: string,
  env: NodeJS.ProcessEnv,
  label: string,
  capture: boolean,
  deadline = performance.now() + captureTimeout,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (capture && performance.now() >= deadline) throw new Error(`${label} timed out.`);
    const child = spawn(file, args, {
      cwd,
      env: windows ? { ...env, NoDefaultCurrentDirectoryInExePath: '1' } : env,
      stdio: capture ? ['ignore', 'pipe', 'ignore'] : 'inherit',
      detached: capture && !windows,
      windowsHide: capture,
    });
    let stdout = '';
    let failure: Error | undefined;
    let stopping: Promise<void> | undefined;

    function stop(error: Error) {
      if (stopping) return;
      failure = error;
      const pid = child.pid;
      if (!pid) return;
      stopping = new Promise<void>((done) => {
        if (windows) {
          execFile(
            join(systemDirectory, 'taskkill.exe'),
            ['/pid', String(pid), '/t', '/f'],
            { windowsHide: true, timeout: 1_000 },
            (error) => {
              if (error) child.kill();
              done();
            },
          );
        } else {
          // Captures own their process group. Interactive npm shares the terminal's group.
          try {
            process.kill(capture ? -pid : pid, capture ? 'SIGKILL' : 'SIGINT');
          } catch {
            // The child may already have exited after the terminal signal.
          }
          done();
        }
      });
    }

    function interrupt() {
      const error = new NpmInterruptedError();
      stop(error);
      failure = error;
    }

    process.on('SIGINT', interrupt);
    const timeout = capture
      ? setTimeout(() => stop(new Error(`${label} timed out.`)), deadline - performance.now())
      : undefined;
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (failure) return;
      stdout += chunk;
      if (stdout.length > 256 * 1024) stop(new Error(`${label} returned too much output.`));
    });
    child.once('error', () => {
      failure ??= new Error(`Could not run ${label}.`);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timeout);
      process.removeListener('SIGINT', interrupt);
      const interrupted =
        signal === 'SIGINT' || code === 130 || code === 0xc000013a || code === -1073741510;
      const error = failure ?? (interrupted ? new NpmInterruptedError() : undefined);
      void Promise.resolve(stopping).then(() => {
        if (error) reject(error);
        else if (code === 0) resolve(stdout);
        else reject(new Error(`${label} failed (${signal ?? `exit code ${code}`}).`));
      });
    });
  });
}

export function captureNpm(
  args: string[],
  cwd: string,
  env = process.env,
  deadline?: number,
): Promise<string> {
  return run(npmCommand(args), cwd, env, `npm ${args[0]}`, true, deadline);
}

export async function runNpm(args: string[], cwd: string, env = process.env): Promise<void> {
  await run(npmCommand(args), cwd, env, `npm ${args.join(' ')}`, false);
}

export function captureCliVersion(entry: string, cwd: string): Promise<string> {
  return run(
    [process.execPath, [entry, '--version']],
    cwd,
    process.env,
    'minahasa --version',
    true,
  );
}

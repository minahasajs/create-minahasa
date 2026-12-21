import { constants } from 'node:fs';
import { access, lstat, mkdtemp, open, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import semver from 'semver';
import {
  captureCliVersion,
  captureNpm,
  captureTimeout,
  NpmInterruptedError,
  runNpm,
  withNpmConfig,
} from './npm.js';

const packageName = '@minahasa.js/cli';
const windows = process.platform === 'win32';
const installHelp = `Install a compatible release with npm install -g ${packageName}@<version>.`;
const npmHelp = 'Check npm root -g, npm permissions, and the global npm bin directory on PATH.';

interface Context {
  requiredApi: number;
  cwd: string;
  projectDirectory: string;
}

type Problem = 'missing' | 'unreadable' | 'broken' | 'incompatible' | 'path' | 'npm';

export type GlobalCliResult =
  | { status: 'ready'; version: string; warnings: string[] }
  | { status: 'unavailable'; reason: Problem; message: string; warnings: string[] };

export type GlobalCliCheck =
  | GlobalCliResult
  | {
      status: 'update';
      installedVersion: string;
      latestVersion: string;
      complete: (accepted: boolean) => Promise<GlobalCliResult>;
    };

type Installed = { version?: string } & ({ entry: string } | { reason: Problem; message: string });

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function versionOf(manifest: Record<string, unknown> | undefined): string | undefined {
  if (manifest?.['name'] !== packageName) return;
  const raw = manifest['version'];
  const value = typeof raw === 'string' ? semver.parse(raw) : null;
  if (!value) return;
  const exact = value.version + (value.build.length ? `+${value.build.join('.')}` : '');
  return raw === exact ? exact : undefined;
}

function releaseRequirements(manifest: Record<string, unknown>) {
  const node = record(manifest['engines'])?.['node'];
  const apis = record(manifest['minahasa'])?.['supportedCliApiVersions'];
  if (
    typeof node !== 'string' ||
    !node.trim() ||
    !semver.validRange(node) ||
    !Array.isArray(apis) ||
    !apis.length ||
    !apis.every((api) => Number.isSafeInteger(api) && api > 0) ||
    new Set(apis).size !== apis.length
  ) {
    return undefined;
  }
  return { node, apis };
}

function compatibility(
  { node, apis }: NonNullable<ReturnType<typeof releaseRequirements>>,
  requiredApi: number,
) {
  if (!semver.satisfies(process.versions.node, node))
    return `does not support Node.js ${process.versions.node}.`;
  return apis.includes(requiredApi) ? undefined : `does not support CLI API ${requiredApi}.`;
}

async function npmRoot(cwd: string) {
  const output = (await captureNpm(['root', '-g'], cwd)).trim();
  if (!isAbsolute(output) || /[\r\n\0]/.test(output)) throw new Error('Invalid global npm root.');
  const root = resolve(output);
  const parent = dirname(root);
  if (basename(root) !== 'node_modules' || (!windows && basename(parent) !== 'lib')) {
    throw new Error('Unexpected global npm root layout.');
  }
  return { root, prefix: windows ? parent : dirname(parent) };
}

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

async function findCli(projectDirectory: string): Promise<string | undefined> {
  const paths = windows ? [projectDirectory] : [];
  for (let dir = resolve(projectDirectory); ; dir = dirname(dir)) {
    // npm run prepends .bin from the project and each parent before the inherited PATH.
    paths.push(join(dir, 'node_modules', '.bin'));
    if (dir === dirname(dir)) break;
  }
  paths.push(...(process.env['PATH'] ?? '').split(delimiter));
  const extensions = windows
    ? (process.env['PATHEXT'] || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : [''];
  for (const path of paths) {
    const directory = resolve(projectDirectory, windows ? path.replace(/^"(.*)"$/, '$1') : path);
    for (const extension of extensions) {
      const file = join(directory, `minahasa${extension.toLowerCase()}`);
      try {
        if (!(await stat(file)).isFile()) continue;
        if (!windows) await access(file, constants.X_OK);
        return file;
      } catch (error) {
        if (windows && (error as NodeJS.ErrnoException).code === 'EACCES') return file;
        if (!isMissing(error) && (error as NodeJS.ErrnoException).code !== 'ENOTDIR') {
          if (windows || (error as NodeJS.ErrnoException).code !== 'EACCES') throw error;
        }
      }
    }
  }
  return undefined;
}

function windowsShim(target: string) {
  // npm's cmd-shim for a bin with the `#!/usr/bin/env node` shebang.
  return [
    '@ECHO off',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
    '',
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ') ELSE (',
    '  SET "_prog=node"',
    ')',
    '',
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & ' +
      `"%_prog%"  "%dp0%\\${target}" %*`,
  ].join('\n');
}

async function inspect(
  { root, prefix }: Awaited<ReturnType<typeof npmRoot>>,
  context: Context,
): Promise<Installed> {
  const directory = join(root, packageName);
  let version: string | undefined;
  try {
    await lstat(directory);
  } catch (error) {
    if (isMissing(error))
      return { reason: 'missing', message: 'The global Minahasa CLI is missing.' };
    return { reason: 'unreadable', message: `Cannot read the global Minahasa CLI. ${npmHelp}` };
  }

  const broken = (known?: string): Installed => ({
    ...(known ? { version: known } : {}),
    reason: 'broken',
    message: `The global Minahasa CLI has an invalid manifest or executable. ${installHelp}`,
  });
  try {
    const canonicalDirectory = await realpath(directory);
    if (relative(join(await realpath(root), packageName), canonicalDirectory)) return broken();
    const manifestPath = join(directory, 'package.json');
    if (!(await lstat(manifestPath)).isFile()) return broken();
    const manifest = record(JSON.parse(await readFile(manifestPath, 'utf8')));
    version = versionOf(manifest);
    if (!manifest || !version) return broken();

    const requirements = releaseRequirements(manifest);
    const problem = requirements
      ? compatibility(requirements, context.requiredApi)
      : 'has missing or invalid Node.js engine or CLI API metadata.';
    if (problem) {
      return {
        version,
        reason: 'incompatible',
        message: `Global Minahasa CLI ${version} ${problem} ${installHelp}`,
      };
    }

    const script = record(manifest['bin'])?.['minahasa'];
    if (typeof script !== 'string' || !script || isAbsolute(script)) return broken(version);
    const entry = resolve(directory, script);
    const target = relative(directory, entry);
    if (!target || target === '..' || target.startsWith('..' + sep) || isAbsolute(target)) {
      return broken(version);
    }
    if (relative(join(canonicalDirectory, target), await realpath(entry))) return broken(version);
    const binDirectory = windows ? prefix : join(prefix, 'bin');
    const shim = join(binDirectory, windows ? 'minahasa.cmd' : 'minahasa');
    if (
      !(await lstat(entry)).isFile() ||
      !/^#!\/usr\/bin\/env node\r?\n/.test((await readFile(entry)).subarray(0, 32).toString())
    ) {
      return broken(version);
    }
    if (windows) {
      const reference = relative(binDirectory, entry);
      if (!/^[\w@.\\-]+$/.test(reference) || !(await lstat(shim)).isFile()) return broken(version);
      const content = (await readFile(shim, 'utf8')).replaceAll('\r\n', '\n').trimEnd();
      if (content !== windowsShim(reference)) return broken(version);
    } else {
      await access(entry, constants.X_OK);
      if (relative(await realpath(entry), await realpath(shim))) return broken(version);
    }

    const selected = await findCli(context.projectDirectory);
    if (
      !selected ||
      relative(await realpath(shim), await realpath(selected)) ||
      (windows &&
        (basename(selected).toLowerCase() !== 'minahasa.cmd' ||
          relative(await realpath(binDirectory), await realpath(dirname(selected)))))
    ) {
      return {
        version,
        reason: 'path',
        message: `The global Minahasa CLI is missing or shadowed on PATH. Make ${binDirectory} the first location that provides minahasa.`,
      };
    }
    return { version, entry };
  } catch (error) {
    if (['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      return {
        ...(version ? { version } : {}),
        reason: 'unreadable',
        message: `Cannot read the global Minahasa CLI. ${npmHelp}`,
      };
    }
    return broken(version);
  }
}

async function globalRegistry(cwd: string, deadline?: number) {
  const raw = await captureNpm(
    ['config', 'get', 'registry', '@minahasa.js:registry', 'offline', '--global', '--logs-max=0'],
    cwd,
    process.env,
    deadline,
  );
  const values = new Map<string, string>();
  for (const line of raw.trim().split(/\r?\n/)) {
    const separator = line.indexOf('=');
    const key = line.slice(0, separator);
    if (separator < 1 || values.has(key)) throw new Error('Invalid npm registry configuration.');
    values.set(key, line.slice(separator + 1));
  }
  const registry = values.get('registry');
  const scoped = values.get('@minahasa.js:registry');
  if (!registry || !scoped || values.get('offline') !== 'false') {
    throw new Error('Global npm registry is unavailable.');
  }
  const effective = scoped === 'undefined' ? registry : scoped;
  for (const value of [registry, effective]) {
    const url = new URL(value);
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new Error('Invalid npm registry URL.');
    }
  }
  // Pin both the CLI scope and the default for dependencies. npm still owns authentication.
  return { npm_config_registry: registry, 'npm_config_@minahasa.js:registry': effective };
}

type Registry = Awaited<ReturnType<typeof globalRegistry>>;

async function latest(cwd: string) {
  const deadline = performance.now() + captureTimeout;
  const registry = await globalRegistry(cwd, deadline);
  // A fresh cache prevents npm from serving stale latest metadata during a registry failure.
  const scratch = await mkdtemp(join(tmpdir(), 'minahasa-npm-view-'));
  try {
    const raw = await captureNpm(
      [
        'view',
        `${packageName}@latest`,
        'name',
        'version',
        'engines',
        'minahasa',
        'dist-tags.latest',
        '--json',
        '--global',
        '--prefer-online',
        '--prefer-offline=false',
        '--fetch-retries=0',
        '--fetch-timeout=4000',
      ],
      cwd,
      withNpmConfig({ ...registry, npm_config_cache: scratch }),
      deadline,
    );
    const value: unknown = JSON.parse(raw);
    const manifest = record(Array.isArray(value) && value.length === 1 ? value[0] : value);
    const version = versionOf(manifest);
    const requirements = manifest && releaseRequirements(manifest);
    if (!requirements || !version || manifest['dist-tags.latest'] !== version) {
      throw new Error('npm did not return a single valid release for the latest tag.');
    }
    return { requirements, version, registry };
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function result(
  installed: Installed,
  cwd: string,
  warnings: string[] = [],
): Promise<GlobalCliResult> {
  if ('reason' in installed) {
    return {
      status: 'unavailable',
      reason: installed.reason,
      message: installed.message,
      warnings,
    };
  }
  try {
    const reported = await captureCliVersion(installed.entry, cwd);
    if (installed.version && reported.trim() === installed.version) {
      return { status: 'ready', version: installed.version, warnings };
    }
  } catch (error) {
    if (error instanceof NpmInterruptedError) throw error;
  }
  return {
    status: 'unavailable',
    reason: 'broken',
    message: `The global Minahasa CLI failed its version check. ${installHelp}`,
    warnings,
  };
}

type NpmLocation = Awaited<ReturnType<typeof npmRoot>>;

async function install(
  location: NpmLocation,
  context: Context,
  release: 'latest' | { version: string; registry: Registry },
): Promise<GlobalCliResult> {
  const target = release === 'latest' ? release : release.version;
  const registry = release === 'latest' ? undefined : release.registry;
  const warnings: string[] = [];
  try {
    await runNpm(
      ['install', '-g', `${packageName}@${target}`],
      context.cwd,
      withNpmConfig({ ...registry, npm_config_prefix: location.prefix }),
    );
  } catch (error) {
    if (error instanceof NpmInterruptedError) throw error;
    warnings.push(`Global Minahasa CLI installation failed. ${npmHelp}`);
  }

  try {
    if (relative(location.root, (await npmRoot(context.cwd)).root)) throw new Error();
  } catch (error) {
    if (error instanceof NpmInterruptedError) throw error;
    return {
      status: 'unavailable',
      reason: 'npm',
      message: `Cannot verify the active global npm root. ${npmHelp}`,
      warnings,
    };
  }

  const installed = await inspect(location, context);
  if (!warnings.length && target !== 'latest' && installed.version !== target) {
    return {
      status: 'unavailable',
      reason: 'broken',
      message: `npm did not install the approved Minahasa CLI version ${target}. ${installHelp}`,
      warnings,
    };
  }
  return result(installed, context.cwd, warnings);
}

async function update(
  location: NpmLocation,
  context: Context,
  release: Awaited<ReturnType<typeof latest>>,
): Promise<GlobalCliResult> {
  // Share the prefix lock with the CLI's own global updater.
  const path = join(location.root, '.minahasa-cli-update.lock');
  let lock;
  try {
    if (relative(location.root, (await npmRoot(context.cwd)).root)) throw new Error();
  } catch (error) {
    if (error instanceof NpmInterruptedError) throw error;
    return {
      status: 'unavailable',
      reason: 'npm',
      message: `Cannot verify the active global npm root. ${npmHelp}`,
      warnings: [],
    };
  }
  try {
    lock = await open(path, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return {
        status: 'unavailable',
        reason: 'npm',
        message:
          'Another global Minahasa CLI update may be in progress. Try again after it finishes.',
        warnings: [],
      };
    }
    return result(await inspect(location, context), context.cwd, [
      `Could not lock the global npm installation for update. ${npmHelp}`,
    ]);
  }
  try {
    // The prompt can stay open while npm configuration changes.
    const registry = await globalRegistry(context.cwd).catch((error: unknown) => {
      if (error instanceof NpmInterruptedError) throw error;
      return undefined;
    });
    const current = await inspect(location, context);
    if (
      !registry ||
      registry.npm_config_registry !== release.registry.npm_config_registry ||
      registry['npm_config_@minahasa.js:registry'] !==
        release.registry['npm_config_@minahasa.js:registry']
    ) {
      return await result(current, context.cwd, [
        'Global CLI update skipped. The npm registry changed or could not be verified. Check registry and offline settings before retrying.',
      ]);
    }
    if (!current.version || !semver.gt(release.version, current.version)) {
      return await result(current, context.cwd);
    }
    return await install(location, context, release);
  } finally {
    await lock.close();
    await rm(path, { force: true });
  }
}

export async function prepareGlobalCli(
  requiredApi: number,
  projectDirectory: string,
  cwd = process.cwd(),
): Promise<GlobalCliCheck> {
  if (!Number.isSafeInteger(requiredApi) || requiredApi <= 0)
    throw new Error('Invalid template CLI API version.');
  const context = { requiredApi, projectDirectory: resolve(cwd, projectDirectory), cwd };
  let location: NpmLocation;
  try {
    location = await npmRoot(cwd);
  } catch (error) {
    if (error instanceof NpmInterruptedError) throw error;
    return {
      status: 'unavailable',
      reason: 'npm',
      message: `Cannot determine the active global npm root. ${npmHelp}`,
      warnings: [],
    };
  }

  const installed = await inspect(location, context);
  if ('reason' in installed && installed.reason === 'missing')
    return install(location, context, 'latest');

  let release: Awaited<ReturnType<typeof latest>>;
  try {
    release = await latest(cwd);
  } catch (error) {
    if (error instanceof NpmInterruptedError) throw error;
    return result(await inspect(location, context), cwd, [
      'Could not check the latest Minahasa CLI release.',
    ]);
  }

  if (!installed.version || !semver.gt(release.version, installed.version)) {
    return result(await inspect(location, context), cwd);
  }
  const problem = compatibility(release.requirements, requiredApi);
  if (problem) {
    const current = await result(await inspect(location, context), cwd);
    if (current.status === 'unavailable') {
      current.warnings.push(`Latest Minahasa CLI ${release.version} ${problem}`);
    }
    return current;
  }

  let completion: Promise<GlobalCliResult> | undefined;
  return {
    status: 'update',
    installedVersion: installed.version,
    latestVersion: release.version,
    complete(accepted) {
      return (completion ??=
        accepted === true
          ? update(location, context, release)
          : inspect(location, context).then((current) => result(current, cwd)));
    },
  };
}

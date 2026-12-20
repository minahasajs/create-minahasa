#!/usr/bin/env node

import { cancel, confirm, intro, isCancel, log, outro, select, text } from '@clack/prompts';
import { cp, lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareGlobalCli } from './global-cli.js';
import { NpmInterruptedError, runNpm } from './npm.js';

const templates = [
  { value: 'minimal', label: 'TypeScript' },
  { value: 'minimal-commonjs', label: 'JavaScript (CommonJS)' },
  { value: 'minimal-esmjs', label: 'JavaScript (ESM)' },
];

function validateName(name: string | undefined) {
  if (
    !name ||
    name.length > 214 ||
    !/^[a-z0-9][a-z0-9_-]*$/.test(name) ||
    /^(?:node_modules|favicon|con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(name)
  ) {
    return 'Enter a project name using lowercase letters, numbers, hyphens, or underscores.';
  }
  return undefined;
}

function cancelled() {
  cancel('Project creation cancelled.');
  process.exitCode = 130;
}

async function main() {
  intro('Create a Minahasa project');

  const name = await text({
    message: 'Project name',
    placeholder: 'my-minahasa-app',
    validate: validateName,
  });

  if (isCancel(name)) return cancelled();

  const template = await select({
    message: 'Choose a template',
    options: templates,
  });

  if (isCancel(template)) return cancelled();

  const target = resolve(name);
  const conflict = new Error('"' + name + '" already exists. Choose a different project name.');
  const existing = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing) throw conflict;

  const metadata = JSON.parse(
    await readFile(new URL('./template-metadata.json', import.meta.url), 'utf8'),
  );
  const requirement = metadata[template];
  const source = fileURLToPath(new URL('../templates/' + template, import.meta.url));
  const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(join(source, 'package-lock.json'), 'utf8'));
  const environment = await readFile(join(source, '.env'), 'utf8');
  const entries = await readdir(source);
  if (
    !requirement ||
    manifest.dependencies?.minahasa !== requirement.coreVersion ||
    lock.packages?.['']?.dependencies?.minahasa !== requirement.coreVersion ||
    lock.packages?.['node_modules/minahasa']?.version !== requirement.coreVersion ||
    !/^APP_NAME[ \t]*=/m.test(environment)
  ) {
    throw new Error('Invalid or outdated project template.');
  }

  let cli = await prepareGlobalCli(requirement.cliApiVersion, target);
  if (cli.status === 'update') {
    const accepted = await confirm({
      message: `Update the global Minahasa CLI from ${cli.installedVersion} to ${cli.latestVersion}?`,
      initialValue: true,
    });
    if (isCancel(accepted)) return cancelled();
    cli = await cli.complete(accepted);
  }
  for (const warning of cli.warnings) log.warn(warning);
  if (cli.status === 'unavailable') log.warn(cli.message);

  const ready = cli.status === 'ready';
  const install = await confirm({
    message: ready
      ? 'Install dependencies and start the development server?'
      : 'Install project dependencies?',
    initialValue: true,
  });
  if (isCancel(install)) return cancelled();

  try {
    await mkdir(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw conflict;
    }
    throw error;
  }

  for (const entry of entries) {
    if (['package.json', 'package-lock.json', '.env', 'node_modules', '.minahasa'].includes(entry))
      continue;
    await cp(join(source, entry), join(target, entry), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  }

  manifest.name = lock.name = lock.packages[''].name = name;
  for (const [file, data] of [
    ['package.json', manifest],
    ['package-lock.json', lock],
  ]) {
    await writeFile(join(target, file), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  }
  await writeFile(
    join(target, '.env'),
    environment.replace(/^APP_NAME[ \t]*=[^\r\n]*/m, 'APP_NAME=' + name),
    { flag: 'wx' },
  );

  if (install) {
    outro('Project created. Installing dependencies...');
    await runNpm(['install'], target);
    if (ready) {
      await runNpm(['run', 'dev'], target, { ...process.env, MINAHASA_CLI_SKIP_UPDATE_CHECK: '1' });
      return;
    }
  }

  const steps = ['Next steps', '  cd ' + name];
  if (!install) steps.push('  npm install');
  if (!ready) steps.push('  Resolve the global CLI issue above before running the server.');
  steps.push('  npm run dev');
  outro(steps.join('\n'));
}

main().catch((error: unknown) => {
  cancel(error instanceof Error ? error.message : String(error));
  process.exitCode = error instanceof NpmInterruptedError ? 130 : 1;
});

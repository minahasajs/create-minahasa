#!/usr/bin/env node

import { cancel, confirm, intro, isCancel, outro, select, text } from '@clack/prompts';
import { spawn } from 'node:child_process';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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

function runNpm(args: string[], cwd: string): Promise<void> {
  const options = { cwd, stdio: 'inherit' } as const;
  const child =
    process.platform === 'win32'
      ? spawn('cmd.exe', ['/d', '/c', 'npm', ...args], options)
      : spawn('npm', args, options);

  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      const reason = signal ?? 'exit code ' + code;
      reject(new Error(`npm ${args.join(' ')} failed (${reason}).`));
    });
  });
}

async function main() {
  intro('Create a Minahasa project');

  const name = await text({
    message: 'Project name',
    placeholder: 'my-minahasa-app',
    validate: validateName,
  });

  if (isCancel(name)) {
    cancel('Project creation cancelled.');
    return;
  }

  const template = await select({
    message: 'Choose a template',
    options: templates,
  });

  if (isCancel(template)) {
    cancel('Project creation cancelled.');
    return;
  }

  const installAndRun = await confirm({
    message: 'Install dependencies and start the development server?',
    initialValue: true,
  });

  if (isCancel(installAndRun)) {
    cancel('Project creation cancelled.');
    return;
  }

  const source = fileURLToPath(new URL('../templates/' + template, import.meta.url));
  const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
  const environment = await readFile(join(source, '.env'), 'utf8');
  const entries = await readdir(source);
  const target = resolve(name);

  try {
    await mkdir(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('"' + name + '" already exists. Choose a different project name.');
    }
    throw error;
  }

  for (const entry of entries) {
    if (entry === 'package.json' || entry === '.env') continue;
    await cp(join(source, entry), join(target, entry), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  }

  await writeFile(
    join(target, 'package.json'),
    JSON.stringify({ ...manifest, name }, null, 2) + '\n',
    { flag: 'wx' },
  );
  await writeFile(
    join(target, '.env'),
    environment.replace(/^APP_NAME[ \t]*=[^\r\n]*/m, 'APP_NAME=' + name),
    { flag: 'wx' },
  );

  if (installAndRun) {
    outro('Project created. Installing dependencies and starting the development server...');
    await runNpm(['install'], target);
    await runNpm(['run', 'dev'], target);
    return;
  }

  outro(['Next steps', '  cd ' + name, '  npm install', '  npm run dev'].join('\n'));
}

main().catch((error: unknown) => {
  cancel(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';

const execFileAsync = promisify(execFile);
const project = fileURLToPath(new URL('../', import.meta.url));
const templates = ['minimal', 'minimal-commonjs', 'minimal-esmjs'];
const legacy = JSON.parse(await readFile(new URL('./core-metadata.json', import.meta.url), 'utf8'));
const exactVersion =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

function readPin(manifest, lock) {
  const sections = ['dependencies', 'devDependencies'].filter((key) =>
    Object.hasOwn(manifest[key] ?? {}, 'minahasa'),
  );
  if (sections.length !== 1) throw new Error('Expected one exact minahasa dependency.');
  const section = sections[0];
  const version = manifest[section].minahasa;
  if (typeof version !== 'string' || !exactVersion.test(version))
    throw new Error('The minahasa dependency must be an exact SemVer version.');
  const root = lock.packages?.[''];
  const entry = lock.packages?.['node_modules/minahasa'];
  if (
    !root ||
    root[section]?.minahasa !== version ||
    ['dependencies', 'devDependencies'].some(
      (key) => key !== section && Object.hasOwn(root[key] ?? {}, 'minahasa'),
    ) ||
    !entry ||
    entry.version !== version ||
    (entry.name !== undefined && entry.name !== 'minahasa') ||
    typeof entry.resolved !== 'string' ||
    !/^https?:\/\//.test(entry.resolved)
  )
    throw new Error(`The minahasa lock entry does not match ${version}.`);
  if (typeof entry.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity))
    throw new Error(`The minahasa lock entry for ${version} requires SHA-512 integrity.`);
  return { version, integrity: entry.integrity };
}

function packageManifest(tarball) {
  const tar = gunzipSync(tarball, { maxOutputLength: 128 * 1024 * 1024 });
  let found;
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString().replace(/\0.*$/s, '');
    const sizeText = header.subarray(124, 136).toString().replace(/\0.*$/s, '').trim();
    if (!/^[0-7]+$/.test(sizeText)) throw new Error('Invalid tar entry size.');
    const size = Number.parseInt(sizeText, 8);
    const start = offset + 512;
    if (!Number.isSafeInteger(size) || start + size > tar.length)
      throw new Error('Truncated core tarball.');
    if (name === 'package/package.json') {
      if (found || ![0, 48].includes(header[156])) throw new Error('Invalid core manifest entry.');
      found = JSON.parse(tar.subarray(start, start + size).toString('utf8'));
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  if (!found) throw new Error('Core tarball has no package/package.json.');
  return found;
}

async function coreManifest(pin, scratch, artifacts) {
  // This projection comes from the verified original 0.0.14 tarball.
  if (pin.version === '0.0.14' && pin.integrity === legacy.integrity) return legacy.manifest;
  let bytes;
  if (artifacts) {
    const digest = Buffer.from(pin.integrity.slice(7), 'base64').toString('hex');
    bytes = await readFile(join(artifacts, `${digest}.tgz`));
  } else {
    const npm = process.env.npm_execpath;
    if (!npm) throw new Error('Run the build through npm to locate the npm executable.');
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        npm,
        'pack',
        `minahasa@${pin.version}`,
        '--ignore-scripts',
        '--prefer-offline',
        '--json',
        '--pack-destination',
        scratch,
      ],
      { cwd: scratch, maxBuffer: 8 * 1024 * 1024 },
    );
    const packed = JSON.parse(stdout);
    const entries = Array.isArray(packed) ? packed : Object.values(packed);
    const filename = entries[0]?.filename;
    if (entries.length !== 1 || typeof filename !== 'string' || basename(filename) !== filename)
      throw new Error('npm pack returned an invalid filename.');
    bytes = await readFile(join(scratch, filename));
  }
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  if (integrity !== pin.integrity)
    throw new Error(`Core tarball integrity does not match ${pin.version}.`);
  return packageManifest(bytes);
}

function apiVersion(manifest, version) {
  if (manifest.name !== 'minahasa' || manifest.version !== version)
    throw new Error(`Core manifest does not match minahasa@${version}.`);
  if (
    manifest.minahasa !== undefined &&
    (!manifest.minahasa ||
      typeof manifest.minahasa !== 'object' ||
      Array.isArray(manifest.minahasa))
  )
    throw new Error(`Invalid minahasa metadata in core ${version}.`);
  if (!Object.hasOwn(manifest.minahasa ?? {}, 'cliApiVersion')) {
    if (version === '0.0.14') return 1;
    throw new Error(`Core ${version} has no minahasa.cliApiVersion.`);
  }
  const api = manifest.minahasa.cliApiVersion;
  if (!Number.isSafeInteger(api) || api <= 0)
    throw new Error(`Invalid minahasa.cliApiVersion in core ${version}.`);
  return api;
}

export async function generateTemplateMetadata({
  root = project,
  output = join(root, 'dist', 'template-metadata.json'),
  artifacts,
} = {}) {
  await rm(output, { force: true });
  const scratchRoot = join(root, '.temp', 'template-metadata');
  await mkdir(scratchRoot, { recursive: true });
  const scratch = await mkdtemp(join(scratchRoot, 'run-'));
  try {
    const result = {};
    const cache = new Map();
    for (const id of templates) {
      try {
        const directory = join(root, 'templates', id);
        const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
        const lock = JSON.parse(await readFile(join(directory, 'package-lock.json'), 'utf8'));
        const pin = readPin(manifest, lock);
        const key = `${pin.version}:${pin.integrity}`;
        if (!cache.has(key))
          cache.set(key, apiVersion(await coreManifest(pin, scratch, artifacts), pin.version));
        result[id] = { coreVersion: pin.version, cliApiVersion: cache.get(key) };
      } catch (error) {
        throw new Error(`Template ${id}: ${error.message}`, { cause: error });
      }
    }
    await mkdir(resolve(output, '..'), { recursive: true });
    await writeFile(output, JSON.stringify(result, null, 2) + '\n');
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  generateTemplateMetadata().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

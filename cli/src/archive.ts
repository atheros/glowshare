import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { zipSync } from 'fflate';
import { fromBufferPromise } from 'yauzl';

const limit = 128 * 1024 ** 2;

export async function contents(data: Uint8Array) {
  const zip = await fromBufferPromise(Buffer.from(data.buffer, data.byteOffset, data.length),
    { lazyEntries: true, autoClose: false, strictFileNames: true });
  try {
    if (zip.entryCount > 10_000) throw new Error('Too many ZIP entries.');
    const files = [];
    for await (const entry of zip.eachEntry()) {
      if (!entry.fileName.endsWith('/')) files.push({ path: entry.fileName, bytes: entry.uncompressedSize });
    }
    if (!files.length) throw new Error('Empty ZIP.');
    return files;
  } finally { zip.close(); }
}

export async function pack(path?: string) {
  if (!path) throw new Error('Choose a source directory or ZIP.');
  const info = await lstat(path);
  if (info.isFile() && /\.zip$/i.test(path)) {
    if (!info.size || info.size > limit) throw new Error('Expected a non-empty ZIP up to 128 MiB.');
    return readFile(path);
  }
  if (!info.isDirectory()) throw new Error('Source must be a directory or ZIP.');
  const root = await realpath(path);
  const files: Record<string, Uint8Array> = Object.create(null);
  let bytes = 0;
  let count = 0;
  async function visit(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const file = join(directory, entry.name);
      const local = relative(root, await realpath(file));
      if (isAbsolute(local) || local.split(sep).includes('..') || entry.name.includes('\\')) {
        throw new Error('Unsafe source path.');
      }
      if (entry.isDirectory()) await visit(file);
      if (entry.isFile()) {
        bytes += (await lstat(file)).size;
        if (++count > 10_000 || bytes > 512 * 1024 ** 2) throw new Error('Site exceeds storage limits.');
        files[local.split(sep).join('/')] = await readFile(file);
      }
    }
  }
  await visit(root);
  if (!count) throw new Error('Source directory is empty.');
  const zip = zipSync(files);
  if (zip.length > limit) throw new Error('Archive exceeds 128 MiB.');
  return zip;
}

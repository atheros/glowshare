import { Readable } from 'node:stream';
import { fromBufferPromise } from 'yauzl';
import { uploadLimit, type UpdateMode } from '../shared/contracts.ts';

export class PublishError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 413;

  constructor(message: string, status: PublishError['status'] = 400) {
    super(message);
    this.status = status;
  }
}

export interface Upload {
  name: string;
  bytes: number;
  open(): Promise<Readable>;
}

export interface SiteFile {
  path: string;
  bytes: number;
}

interface IncomingFile extends SiteFile {
  open(): Promise<Readable>;
}

const unsafeSegment = /[<>:"\\|?*\u0000-\u001f\u007f]|[ .]$/;
const reservedName = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
export const maxSiteBytes = 512 * 1024 ** 2;
export const maxSiteFiles = 10_000;

export function safePath(path: string) {
  if (path.length > 600 || path.split('/').some(segment =>
    !segment || Buffer.byteLength(segment) > 240 || unsafeSegment.test(segment) || reservedName.test(segment))) {
    throw new PublishError('One file has an unsupported path. Check the file or ZIP and try again.');
  }
  return path;
}

function isZip(upload: Upload) {
  return upload.name.toLowerCase().endsWith('.zip');
}

export async function withFiles<T>(uploads: Upload[], mode: UpdateMode, use: (files: IncomingFile[]) => Promise<T>) {
  if (uploads.length === 0) throw new PublishError('Choose at least one file to upload.');
  if (uploads.reduce((sum, file) => sum + file.bytes, 0) > uploadLimit) {
    throw new PublishError('The upload exceeds 128 MiB.', 413);
  }
  if (uploads.length > maxSiteFiles) throw new PublishError('The upload contains too many files.', 413);
  const archive = uploads.length === 1 && isZip(uploads[0]) ? uploads[0] : null;
  if (mode === 'merge' && !archive) throw new PublishError('Choose one ZIP to merge.');
  if (mode === 'add' && uploads.some(isZip)) throw new PublishError('Choose individual files to add. To upload a ZIP, choose Merge ZIP or Replace site.');
  if (!archive) {
    if (uploads.some(isZip)) throw new PublishError('Upload a ZIP on its own.');
    return use(uploads.map(upload => ({ ...upload, path: safePath(upload.name) })));
  }

  const chunks = await (await archive.open()).toArray();
  const zip = await fromBufferPromise(Buffer.concat(chunks), { lazyEntries: true, autoClose: false, strictFileNames: true })
    .catch(() => { throw new PublishError('This ZIP could not be opened. Create a new archive and try again.'); });
  try {
    if (zip.entryCount > maxSiteFiles) throw new PublishError('The ZIP contains too many entries.', 413);
    const files: IncomingFile[] = [];
    let bytes = 0;
    try {
      for await (const entry of zip.eachEntry()) {
        if (entry.fileName.endsWith('/')) continue;
        const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
        if (mode === 0o120000 || entry.generalPurposeBitFlag & 1) {
          throw new PublishError('The ZIP contains a symbolic link or encrypted file.');
        }
        bytes += entry.uncompressedSize;
        if (bytes > maxSiteBytes) throw new PublishError('The ZIP expands beyond 512 MiB.', 413);
        files.push({
          path: safePath(entry.fileName), bytes: entry.uncompressedSize,
          open: () => zip.openReadStreamPromise(entry),
        });
      }
    } catch (error) {
      if (error instanceof PublishError) throw error;
      throw new PublishError('This ZIP contains an invalid entry. Check the archive and try again.');
    }
    if (files.length === 0) throw new PublishError('The ZIP does not contain any files.');
    const folder = files[0].path.split('/')[0];
    if (files.every(file => file.path.startsWith(`${folder}/`)) && files.some(file => file.path === `${folder}/index.html`)) {
      for (const file of files) file.path = file.path.slice(folder.length + 1);
    }
    return await use(files);
  } finally {
    zip.close();
  }
}

export function inventory(previous: SiteFile[], incoming: SiteFile[], mode: UpdateMode) {
  const paths = new Map<string, SiteFile>();
  const spellings = new Map<string, string>();
  const folders = new Set<string>();
  const uploaded = new Set<string>();
  for (const file of [...previous, ...incoming]) {
    const segments = file.path.split('/');
    let path = '';
    for (const segment of segments) {
      path = path ? `${path}/${segment}` : segment;
      const key = path.toLowerCase();
      const other = spellings.get(key);
      if (other && other !== path) throw new PublishError('File and folder names must be unique regardless of capitalization.', 409);
      spellings.set(key, path);
      if (path !== file.path) folders.add(path);
    }
    paths.set(file.path, { path: file.path, bytes: file.bytes });
  }
  for (const file of incoming) {
    if (uploaded.has(file.path)) throw new PublishError(`The upload contains more than one copy of ${file.path}.`, 409);
    uploaded.add(file.path);
  }
  for (const file of previous) {
    if (mode === 'add' && uploaded.has(file.path)) throw new PublishError(`${file.path} already exists. Use Merge ZIP to overwrite files.`, 409);
  }
  const files = [...paths.values()];
  if (files.some(file => folders.has(file.path))) throw new PublishError('A file and folder share the same path.', 409);
  const bytes = files.reduce((total, file) => total + file.bytes, 0);
  if (bytes > maxSiteBytes || files.length > maxSiteFiles) throw new PublishError('The resulting site exceeds its storage limit.', 413);
  return { files, bytes };
}

import { z } from 'zod';
import { updateModeSchema, uploadLimit } from './contracts.ts';

export const maxSiteFiles = 10_000;

export function isZip(name: string) {
  return name.toLowerCase().endsWith('.zip');
}

export const uploadSchema = z.object({
  mode: updateModeSchema,
  files: z.array(z.object({ name: z.string(), bytes: z.int().nonnegative() }))
    .min(1, 'Choose at least one file to upload.')
    .max(maxSiteFiles, 'The upload contains too many files.'),
}).superRefine(({ mode, files }, ctx) => {
  if (files.reduce((total, file) => total + file.bytes, 0) > uploadLimit) {
    ctx.addIssue({ code: 'custom', message: 'The upload exceeds 128 MiB.', params: { status: 413 } });
    return;
  }
  const zip = files.some(file => isZip(file.name));
  if (mode === 'merge' && (!zip || files.length !== 1)) {
    ctx.addIssue({ code: 'custom', message: 'Choose one ZIP to merge.' });
  } else if (mode === 'add' && zip) {
    ctx.addIssue({ code: 'custom', message: 'Choose individual files to add. To upload a ZIP, choose Merge ZIP or Replace site.' });
  } else if (zip && files.length > 1) {
    ctx.addIssue({ code: 'custom', message: 'Upload a ZIP on its own.' });
  }
});

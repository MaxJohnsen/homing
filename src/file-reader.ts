// Reads one file someone else made, in a process of its own (files.ts), and answers with what it
// says. What the file is comes from its first bytes, and a file of any other kind is refused.

import { pictureOf, picturesMost, sizeOf } from './file-images.ts';
import { office } from './file-office.ts';
import { FileRefused, Full, plainText, Writing } from './file-text.ts';
import type { FileRead } from './files.ts';
import { ZipRefused } from './zip.ts';

/** How the files that aren't read start: old Office files aside, which can also be a locked new one. */
const oldOffice = 'd0cf11e0a1b11ae1';
const archive = '504b0304';
/** Rich Text, whose own markup would read as noise. */
const richText = '{\\rtf';

async function read(bytes: Buffer, at: number): Promise<FileRead> {
  const start = bytes.toString('hex', 0, 8);
  if (start === oldOffice) {
    // A locked Word, Excel or PowerPoint file is wrapped in the old kind, with this in it.
    return { refused: bytes.includes(Buffer.from('EncryptedPackage', 'utf16le')) ? 'locked' : 'unsupported' };
  }
  if (sizeOf(bytes)) return { kind: 'image', text: '', images: [await pictureOf(bytes, picturesMost)] };

  const writing = new Writing();
  const written = () => ({ text: writing.text, ...(writing.cut && { cut: true as const }) });
  // A PDF may have a little before its header.
  if (bytes.subarray(0, 1024).includes('%PDF-')) {
    // Only for a PDF, since loading what reads one takes as long as reading any other file.
    const { pdf } = await import('./file-pdf.ts');
    const { parts, imagePages, images, until } = await pdf(bytes, at, writing);
    return { kind: 'pdf', ...written(), parts, imagePages, images, ...(until !== undefined && { until }) };
  }
  if (start.startsWith(archive)) {
    const { kind, parts } = office(bytes, writing);
    return { kind, ...written(), ...(parts !== undefined && { parts }), images: [] };
  }
  const text = bytes.subarray(0, richText.length).toString('latin1') === richText ? undefined : plainText(bytes);
  if (text === undefined) return { refused: 'unsupported' };
  try {
    writing.whole(text);
  } catch (error) {
    if (!(error instanceof Full)) throw error;
  }
  return { kind: 'text', ...written(), images: [] };
}

/** Why reading failed, without a word of what the file says. */
function refusal(error: unknown): FileRead {
  if (error instanceof FileRefused) return { refused: error.reason };
  if (error instanceof ZipRefused) return { refused: error.reason === 'too large' || error.reason === 'too many files' ? 'too much' : 'broken' };
  // What an array or a string too large to hold throws.
  if (error instanceof RangeError && /allocation failed|Invalid (array|string|typed array)/.test(error.message)) return { refused: 'too much' };
  return { refused: 'broken' };
}

/** Answers, and ends the process once the answer is on its way. */
const answer = (read: FileRead) => process.send!(read, () => process.exit());

process.on('disconnect', () => process.exit());
// One damaged thing in a PDF that pdf.js gives up on by itself isn't the whole file.
process.on('unhandledRejection', () => {});
process.on('uncaughtException', (error) => answer(refusal(error)));
process.once('message', ({ bytes, at }: { bytes: Uint8Array; at: number }) => {
  read(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), at).catch(refusal).then(answer);
});
// Everything it needs is here, so what stops it from now on is the file.
process.send!('ready');

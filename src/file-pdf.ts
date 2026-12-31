// Reads a PDF with pdf.js: its text page by page, and as images the pages that only show something,
// such as a scan's. Each page's text starts with a line that says which it is, so every place in the
// text is on a page. The text never depends on where reading starts, and only the pages asked for
// are drawn, since drawing one takes long.

import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { fileURLToPath } from 'node:url';
import { AnnotationType, getDocument, OPS, PasswordException, VerbosityLevel, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { jpeg, longEdge, picturesMost, pixelsMost } from './file-images.ts';
import { FileRefused, Full, onLine, type Writing } from './file-text.ts';
import type { FileImage, ImagePage } from './files.ts';

/** The most images one reading gives, and how far on from where it starts the pages it draws begin. */
const imagesMost = 3;
const stretch = 10_000;
/**
 * With fewer letters and digits than these, a page is shown as an image too: with hardly any, if it
 * paints anything, and with few, if it has a picture, such as a scan with a stamp from signing it.
 */
const hardlyAny = 50;
const few = 300;

const packaged = (folder: string) => fileURLToPath(new URL(`${folder}/`, import.meta.resolve('pdfjs-dist/package.json')));

/** Opens the PDF, with what pdf.js needs taken from its package. It never runs a script in one, or fetches anything. */
const open = (bytes: Uint8Array, options: object = {}) =>
  getDocument({
    // A copy, since pdf.js takes what it's given.
    data: new Uint8Array(bytes),
    cMapUrl: packaged('cmaps'),
    standardFontDataUrl: packaged('standard_fonts'),
    wasmUrl: packaged('wasm'),
    useSystemFonts: false,
    disableFontFace: true,
    maxImageSize: pixelsMost,
    verbosity: VerbosityLevel.WARNINGS,
    ...options,
  }).promise;

export async function pdf(bytes: Uint8Array, at: number, writing: Writing): Promise<{ parts: number; imagePages: ImagePage[]; images: FileImage[]; until?: number }> {
  const file = await open(bytes).catch((error) => {
    throw new FileRefused(error instanceof PasswordException ? 'locked' : 'broken');
  });
  // Opened again only to look at what pages paint, which `paints` explains.
  let looking: Promise<PDFDocumentProxy> | undefined;
  const lookAt = async (number: number) => (await (looking ??= open(bytes, { maxImageSize: 0 }))).getPage(number);

  /** The pages shown as images, and where in the text each starts. */
  const shown: ImagePage[] = [];
  try {
    for (let number = 1; number <= file.numPages; number++) {
      // A page that can't be read is left at that, and the others still say what they do.
      const page = await file.getPage(number).catch(() => undefined);
      const text = page && (await textOf(page).catch(() => undefined));
      writing.gap();
      const start = writing.length;
      if (text === undefined) writing.line(`[Page ${number}, which can’t be read]`);
      else {
        const letters = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
        if (letters < few && (await paints(() => lookAt(number), letters < hardlyAny ? painting : pictures))) {
          shown.push({ page: number, at: start });
          writing.line(`[Page ${number}, shown as an image]`);
        } else writing.line(text ? `[Page ${number}]` : `[Page ${number}, empty]`);
      }
      if (text) writing.line(text);
      page?.cleanup();
    }
  } catch (error) {
    if (!(error instanceof Full)) throw error;
  }

  const text = writing.text;
  const from = at <= 0 ? 0 : text.lastIndexOf('\n', Math.min(at, text.length) - 1) + 1;
  // Counted from the place itself, since on a long line reading starts nearer to it than the line does.
  const wanted = shown.filter((page) => page.at >= from && page.at < Math.max(at, from) + stretch);
  const drawn = wanted.slice(0, imagesMost);
  const images: FileImage[] = [];
  let left = picturesMost;
  for (const [index, { page }] of drawn.entries()) {
    // One that can't be drawn is left out, and the rest of the file still reads.
    leftOut = false;
    const canvas = await file.getPage(page).then(draw).catch(() => undefined);
    // Without an image too large to unpack, such as a drawing scanned finely, it would only look blank.
    if (!canvas || leftOut) continue;
    const image = await jpeg(canvas, Math.floor(left / (drawn.length - index)));
    left -= image.length;
    images.push({ page, type: 'image/jpeg', bytes: image });
  }
  return { parts: file.numPages, imagePages: shown, images, until: wanted[imagesMost]?.at };
}

/**
 * A page's text in the order it's written, with its lines, a blank one where there's more room
 * between them, and a tab where columns stand apart, so two numbers side by side never read as one. Then what's filled in on it, which isn't part
 * of the page itself: form fields, and text typed on top.
 */
async function textOf(page: PDFPageProxy): Promise<string> {
  const { items } = await page.getTextContent();
  let text = '';
  let line = '';
  let last: number | undefined;
  for (const item of items) {
    if (!('str' in item)) continue;
    const height = item.height || Math.hypot(item.transform[2], item.transform[3]);
    if (item.str.trim()) {
      const y = item.transform[5];
      if (!line && last !== undefined && Math.abs(last - y) > height * 2) text += '\n';
      last = y;
      line += item.str;
    } else if (line && item.str) line += item.width > height * 0.6 ? '\t' : ' ';
    if (item.hasEOL && line) {
      text += `${line.trimEnd()}\n`;
      line = '';
    }
  }
  text += line;

  const filled: string[] = [];
  for (const note of await page.getAnnotations()) {
    if (note.annotationType === AnnotationType.FREETEXT) filled.push((note.textContent ?? []).join('\n') || note.contentsObj?.str || '');
    if (note.annotationType !== AnnotationType.WIDGET || note.hidden || note.password) continue;
    const value = note.checkBox || note.radioButton ? (note.fieldValue === (note.exportValue ?? note.buttonValue) ? 'checked' : '') : [note.fieldValue ?? ''].flat().join(', ');
    if (typeof value === 'string' && value.trim()) filled.push(`${onLine(note.alternativeText || note.fieldName || 'Field')}: ${value}`);
  }
  return [text.trim(), ...filled.map((value) => value.trim()).filter(Boolean)].filter(Boolean).join('\n');
}

/** What puts pictures on a page, and what puts anything there, shapes and shades too. Text is left out, since it was read. */
const pictures = new Set([OPS.paintSolidColorImageMask, OPS.paintImageMaskXObject, OPS.paintInlineImageXObject, OPS.paintImageXObject]);
const painting = new Set([...pictures, OPS.constructPath, OPS.shadingFill]);

/** Whether pdf.js left out an image for its size since this was last cleared, which it only ever says as a warning. */
let leftOut = false;
console.warn = (message: unknown) => {
  if (String(message).includes('Image exceeded maximum allowed size')) leftOut = true;
};

/**
 * Whether a page paints any of these. Unpacking a scan's images only to know they're there
 * takes seconds, so it's asked of a copy opened to allow no image at all, which leaves each one out
 * before it's unpacked.
 */
async function paints(page: () => Promise<PDFPageProxy>, any: Set<number>): Promise<boolean> {
  try {
    leftOut = false;
    const found = await page();
    const { fnArray } = await found.getOperatorList();
    found.cleanup();
    return leftOut || fnArray.some((operation) => any.has(operation));
  } catch {
    return true;
  }
}

/** A page as it looks, on white, with its longest edge as long as an image's may be. */
async function draw(page: PDFPageProxy): Promise<Canvas> {
  const { width, height } = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: longEdge / Math.max(width, height) });
  const canvas = createCanvas(Math.max(1, Math.round(viewport.width)), Math.max(1, Math.round(viewport.height)));
  // The canvas is Node's, and pdf.js's types know only the browser's.
  await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport, background: 'white' }).promise;
  page.cleanup();
  return canvas;
}

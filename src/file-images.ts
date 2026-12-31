// The images a file is read as: a photo or a screenshot, and the pages of a PDF only an image shows.
// Each is made no larger than an assistant can use, and small enough for an answer to carry.

import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';
import { FileRefused } from './file-text.ts';
import type { FileImage } from './files.ts';

/** The longest edge of an image, in pixels, and the most bytes the images of one reading take together. */
export const longEdge = 1568;
export const picturesMost = 700_000;
/** The most pixels an image may have to be opened, and the most a page's images may. */
export const pixelsMost = 50_000_000;

type Size = { type: 'jpeg' | 'png' | 'gif' | 'webp'; width: number; height: number };

/** What kind of image the bytes are and how large, from its header alone, before any of it is unpacked. */
export function sizeOf(bytes: Buffer): Size | undefined {
  const starts = (text: string, at = 0) => bytes.toString('latin1', at, at + text.length) === text;
  try {
    if (starts('\x89PNG\r\n\x1a\n')) return { type: 'png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    if (starts('GIF8')) return { type: 'gif', width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
    if (starts('RIFF') && starts('WEBP', 8)) {
      if (starts('VP8X', 12)) return { type: 'webp', width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
      if (starts('VP8 ', 12)) return { type: 'webp', width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
      const packed = bytes.readUInt32LE(21);
      return { type: 'webp', width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 };
    }
    if (starts('\xff\xd8\xff')) {
      // A JPEG says its size in its frame's header, after segments of other things.
      for (let at = 2; ; ) {
        while (bytes.readUInt8(at) === 0xff) at++;
        const marker = bytes.readUInt8(at++);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { type: 'jpeg', width: bytes.readUInt16BE(at + 5), height: bytes.readUInt16BE(at + 3) };
        }
        at += bytes.readUInt16BE(at);
      }
    }
  } catch {
    // It ends inside its header.
    throw new FileRefused('broken');
  }
  return undefined;
}

/** An image file, turned as it's meant to be seen, and made smaller if it's large. */
export async function pictureOf(bytes: Buffer, most: number): Promise<FileImage> {
  const size = sizeOf(bytes)!;
  if (size.width * size.height > pixelsMost) throw new FileRefused('too much');
  const image = await loadImage(bytes);
  const scale = Math.min(1, longEdge / Math.max(image.width, image.height));
  const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  // A screenshot or a drawing stays sharp as PNG, if it's small enough.
  if (size.type !== 'jpeg') {
    const png = await canvas.encode('png');
    if (png.length <= most) return { type: 'image/png', bytes: png };
  }
  return { type: 'image/jpeg', bytes: await jpeg(canvas, most) };
}

/** What's drawn, as a JPEG on white of at most so many bytes: in lower quality if it must be, and then smaller. */
export async function jpeg(drawn: Canvas, most: number): Promise<Uint8Array> {
  for (let scale = 1; ; scale *= 0.8) {
    const canvas = createCanvas(Math.max(1, Math.round(drawn.width * scale)), Math.max(1, Math.round(drawn.height * scale)));
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(drawn, 0, 0, canvas.width, canvas.height);
    for (const quality of [85, 70, 55]) {
      const bytes = await canvas.encode('jpeg', quality);
      if (bytes.length <= most || canvas.width * canvas.height < 10_000) return bytes;
    }
  }
}

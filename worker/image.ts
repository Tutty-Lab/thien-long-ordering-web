import { PhotonImage, resize, SamplingFilter } from '@cf-wasm/photon/workerd';
import { imageSize } from 'image-size';
import { Buffer } from 'node:buffer';

const limit = 128 * 1024;
export const dimensions = (bytes: Buffer) => imageSize(bytes);
function convert(bytes: Buffer, max: number) {
  const { width, height, type } = dimensions(bytes);
  if (!['jpg','png','webp'].includes(type ?? '') || width * height > 4000000)
    throw Error('Unsupported image');
  const input = PhotonImage.new_from_byteslice(bytes);
  let resized: PhotonImage | undefined;
  try {
    const ratio = max / Math.max(width, height);
    if (ratio < 1) resized = resize(input, Math.max(1, Math.round(width * ratio)),
      Math.max(1, Math.round(height * ratio)), SamplingFilter.Triangle);
    return Buffer.from((resized ?? input).get_bytes_webp());
  } finally {
    resized?.free();
    input.free();
  }
}
export const thumbnail = (bytes: Buffer) => convert(bytes, 240);
export function normalizeImage(value: string) {
  if (!value.startsWith('data:')) return value;
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[2].length % 4) throw Error('Invalid image');
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > limit) throw Error('Image too large');
  const result = convert(bytes, 960);
  if (result.length > limit) throw Error('Image too large');
  return 'data:image/webp;base64,' + result.toString('base64');
}

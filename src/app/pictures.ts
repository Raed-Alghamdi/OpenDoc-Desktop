// What can be added as a picture, decided in the window before anything is uploaded (the service checks again: assets/imports.ts).
import { compareNewest, sortItems } from './libraryFilters';

export const pictureAccept = '.png,.jpg,.jpeg,image/png,image/jpeg';
export const pictureLimit = 50_000_000;

const extension = (name: string) => /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? '';
export const isPictureName = (name: string) => ['png', 'jpg', 'jpeg'].includes(extension(name));

/** Why this cannot be added, and what to do about it; undefined for one that can. */
export function refusal({ name, size }: { name: string; size: number }, folder = false) {
  if (folder) return 'Folders cannot be added. Open it and choose the pictures inside.';
  const kind = extension(name);
  if (kind === 'heic' || kind === 'heif') return 'HEIC pictures cannot be used yet. Save it as JPEG first.';
  if (['webp', 'gif', 'tif', 'tiff', 'bmp', 'avif', 'svg'].includes(kind)) return `${kind.toUpperCase()} pictures cannot be used. Save it as PNG or JPEG first.`;
  if (kind === 'zip') return 'This is not a picture. To import a design pack, drop it on its own.';
  if (!isPictureName(name)) return 'Only PNG and JPEG pictures can be added.';
  if (!size) return 'The file is empty.';
  if (size > pictureLimit) return 'It is over 50 MB. Make it smaller first.';
  return undefined;
}

/** A first title from the file's name, for the user to change. */
export function pictureTitle(name: string) {
  const words = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 200) || 'Picture';
}

/**
 * Whether a drag over the window is one for pictures: files, and not only ZIP archives, which are design packs and go to Import.
 * Only the types can be read before the drop.
 */
export function pictureDrag(data: { types: readonly string[]; items?: ArrayLike<{ kind: string; type: string }> } | null) {
  if (!data || !Array.from(data.types).includes('Files')) return false;
  const files = Array.from(data.items ?? []).filter(item => item.kind === 'file');
  return !files.length || !files.every(item => /zip/i.test(item.type));
}

/** The documents to choose a picture's owner from, the last edited first: that is the one a person is after. */
export function recentFirst<T extends { updatedAt?: string }>(documents: readonly T[]): T[] {
  return sortItems(documents, (a, b) => compareNewest(a.updatedAt, b.updatedAt));
}

/** The EXIF orientation of a JPEG, 1 to 8, where 1 (or no note at all) means the pixels are upright already. */
export function jpegOrientation(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return 1;
  // Segments before the picture data: a marker, a length, then the content. EXIF is an APP1 holding a TIFF directory.
  for (let at = 2; at + 4 <= bytes.length;) {
    const marker = view.getUint16(at), length = view.getUint16(at + 2);
    if (marker >> 8 !== 0xff || marker === 0xffda || length < 2) break;
    if (marker === 0xffe1 && at + 18 <= bytes.length && view.getUint32(at + 4) === 0x45786966) {
      const tiff = at + 10, little = view.getUint16(tiff) === 0x4949, directory = tiff + view.getUint32(tiff + 4, little);
      const count = directory + 2 <= bytes.length ? view.getUint16(directory, little) : 0;
      for (let entry = directory + 2; entry < directory + 2 + count * 12 && entry + 10 <= bytes.length; entry += 12) {
        if (view.getUint16(entry, little) !== 0x0112) continue;
        const value = view.getUint16(entry + 8, little);
        return value >= 1 && value <= 8 ? value : 1;
      }
    }
    at += 2 + length;
  }
  return 1;
}

/**
 * What to upload for a chosen file; it throws when the file can no longer be read. The PDF does not read a JPEG's
 * orientation note, so a photo that relies on it is redrawn here the way it is shown.
 */
export async function uploadBytes(file: Blob): Promise<Blob> {
  const original = new Blob([await file.arrayBuffer()], { type: file.type });
  if (jpegOrientation(new Uint8Array(await original.slice(0, 256_000).arrayBuffer())) === 1) return original;
  try {
    const image = await createImageBitmap(original, { imageOrientation: 'from-image' });
    const canvas = new OffscreenCanvas(image.width, image.height);
    canvas.getContext('2d')!.drawImage(image, 0, 0);
    image.close();
    return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
  } catch { return original; /* Not a picture after all: the service says so. */ }
}

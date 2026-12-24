// What can be added as a picture, decided in the window before anything is uploaded (the service checks again: assets/imports.ts).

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

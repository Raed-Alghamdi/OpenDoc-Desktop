/**
 * The PDF engine writes the words a reader sees outside the pages (the title, the outline, descriptions of pictures) as
 * UTF-8. PDF readers take such a string for Latin letters, so an Arabic title, an accent or a dash turns into signs like
 * "Ø§Ù„". A PDF holds other letters as UTF-16 with a byte order mark (ISO 32000-1, 7.9.2.2), and this writes them so. The
 * objects move, so the table that says where each one starts is written again; every other byte stays as the engine made it.
 */
const written = /\/(Title|Author|Subject|Alt|Contents|Desc) \(((?:[^\\()]|\\[\\()])*)\)/g; // the engine escapes \ ( and ) and nothing else

/** `text` as a PDF string; null when it can stay as it is. `text` has one character for each byte. */
function readable(text: string) {
  if (!/[\x80-\xff]/.test(text)) return null;
  let words: string;
  try { words = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(text.replace(/\\([\\()])/g, '$1'), 'latin1')); }
  catch { return null; } // Not UTF-8, so not one of these: an engine that writes them right needs no help.
  let hex = 'FEFF';
  for (let index = 0; index < words.length; index++) hex += words.charCodeAt(index).toString(16).toUpperCase().padStart(4, '0');
  return `<${hex}>`;
}

/** Where each object starts, from the table at the end of the file. Null when the file is not laid out as the engine does it. */
function objects(file: Buffer) {
  const end = /startxref\n(\d+)\n%%EOF\n$/.exec(file.toString('latin1', Math.max(0, file.length - 48)));
  if (!end) return null;
  const table = Number(end[1]);
  const head = /^xref\n0 (\d+)\n0000000000 65535 f \n/.exec(file.toString('latin1', table, table + 48));
  if (!head) return null;
  const count = Number(head[1]) - 1, first = table + head[0].length, after = first + count * 20;
  const starts: number[] = [];
  for (let index = 0; index < count; index++) {
    const entry = /^(\d{10}) 00000 n \n$/.exec(file.toString('latin1', first + index * 20, first + (index + 1) * 20));
    const start = entry ? Number(entry[1]) : -1;
    const name = `${index + 1} 0 obj\n`;
    if (start < (starts.at(-1) ?? 0) || start >= table || file.toString('latin1', start, start + name.length) !== name) return null;
    starts.push(start);
  }
  if (!starts.length || file.toString('latin1', after, after + 8) !== 'trailer\n') return null;
  return { starts, table, trailer: file.toString('latin1', after, file.length - end[0].length) };
}

/** `pdf` with its title, outline and descriptions in letters every PDF reader shows; `pdf` itself when they are already. */
export function withReadableText(pdf: Uint8Array): Uint8Array {
  const file = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength);
  const found = objects(file);
  if (!found) return pdf;
  const { starts, table, trailer } = found;
  const parts = [file.subarray(0, starts[0])];
  let position = starts[0], changed = false, entries = '';
  for (let index = 0; index < starts.length; index++) {
    let object = file.subarray(starts[index], starts[index + 1] ?? table);
    // Pages, fonts and pictures are streams of bytes: none of this is in them.
    if (!object.includes('stream\n')) {
      const before = object.toString('latin1');
      const after = before.replace(written, (whole, key: string, text: string) => { const string = readable(text); return string ? `/${key} ${string}` : whole; });
      if (after !== before) { object = Buffer.from(after, 'latin1'); changed = true; }
    }
    entries += `${String(position).padStart(10, '0')} 00000 n \n`;
    position += object.length;
    parts.push(object);
  }
  if (!changed) return pdf;
  parts.push(Buffer.from(`xref\n0 ${starts.length + 1}\n0000000000 65535 f \n${entries}${trailer}startxref\n${position}\n%%EOF\n`, 'latin1'));
  // Bytes of its own, as the engine returns them: PDF.js takes no Buffer, and may hand the memory behind the bytes to a worker.
  const repaired = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) { repaired.set(part, at); at += part.length; }
  return repaired;
}

import { readFile } from 'node:fs/promises';
import type { HandSupport } from '../shared/templates';
import { templateFile } from './templates';

// What filling a new document in by hand (text only, in the reader) can do with a template, read from the template itself so
// that the user's own templates are judged like the shipped ones.

/**
 * A starter that cannot be finished without pictures says so in its source: `opendoc-needs-pictures` in a comment. The second
 * wording is the one the Image story starter has had since before the marker, in workspaces that are never given the new copy.
 */
const needsPictures = /opendoc-needs-pictures|Missing image props intentionally show a placeholder/;

export async function templateHand(root: string, id: string): Promise<HandSupport> {
  const starter = await readFile(await templateFile(root, id, 'starter.tsx'), 'utf8');
  // The same test createFromTemplate uses to give an instance its own data.json.
  const data = await templateFile(root, id, 'data.json').then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
  return { data, pictures: needsPictures.test(starter) };
}

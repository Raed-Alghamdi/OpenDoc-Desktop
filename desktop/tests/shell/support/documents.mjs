// Small documents for the window tests of Trash and search, written straight into a scratch workspace.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const text = value => `{${JSON.stringify(value)}}`;

/** A document whose text is `paragraphs`, one block each; `arabic` lays it out right to left. */
export async function writeDocument(workspace, id, { title, paragraphs, project = 'getting-started', arabic = false }) {
  await mkdir(join(workspace, 'documents', id), { recursive: true });
  await writeFile(join(workspace, 'documents', id, 'index.tsx'), `import { Document, Pages, Heading, Paragraph, type DocumentMeta } from 'opendoc';
export const meta: DocumentMeta = { title: ${JSON.stringify(title)}, description: '', kind: 'note', theme: 'neutral' };
export default function Note() {
  return <Document title={meta.title}${arabic ? ' direction="rtl" lang="ar"' : ''}><Pages title={meta.title}>
    <Heading id="${id}-title" level={1}>${text(title)}</Heading>
${paragraphs.map((paragraph, index) => `    <Paragraph id="${id}-${index}">${text(paragraph)}</Paragraph>`).join('\n')}
  </Pages></Document>;
}
`);
  const file = join(workspace, 'projects.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  if (project) manifest.assignments[id] = project;
  await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
}

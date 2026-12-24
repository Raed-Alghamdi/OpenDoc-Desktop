import { useState } from 'react';
import { Button } from './ui';
import { Icon } from './ui/Icon';

/** A draft that no longer fits the document cannot be saved: its wording can be taken along before it is discarded. */
export function CopyWording({ edits }: { edits: readonly { replacement: unknown }[] }) {
  const [said, setSaid] = useState('');
  const copy = () => void navigator.clipboard.writeText(edits.map(edit => String(edit.replacement)).join('\n\n'))
    .then(() => setSaid('Wording copied.'), () => setSaid('Copying isn’t available here. Open the text with Edit and copy it there.'));
  return <><Button onClick={copy}><Icon name={said === 'Wording copied.' ? 'check' : 'copy'} size={14} />Copy my wording</Button>{said && <span>{said}</span>}</>;
}

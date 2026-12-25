import { useEffect, useState } from 'react';
import { IconButton } from './ui';
import { Icon } from './ui/Icon';
import './fill-in.css';

export function FillInLine({ onDismiss }: { onDismiss: () => void }) {
  // Put in after the line itself, and after the dialog that led here has gone, so that a screen reader says it.
  const [text, setText] = useState('');
  useEffect(() => { const timer = setTimeout(() => setText('Click any text to replace it, and save now and then. To add or remove parts, ask your agent.'), 400); return () => clearTimeout(timer); }, []);
  return <div className="fill-in-line" role="note">
    <Icon name="edit" size={15} />
    <p role="status">{text}</p>
    <IconButton label="Dismiss this tip" onClick={onDismiss}><Icon name="close" size={14} /></IconButton>
  </div>;
}

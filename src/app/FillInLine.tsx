import { IconButton } from './ui';
import { Icon } from './ui/Icon';
import './fill-in.css';

export function FillInLine({ onDismiss }: { onDismiss: () => void }) {
  return <div className="fill-in-line" role="note">
    <Icon name="edit" size={15} />
    <p>Click any text to replace it. To add or remove parts, ask your agent.</p>
    <IconButton label="Dismiss this tip" onClick={onDismiss}><Icon name="close" size={14} /></IconButton>
  </div>;
}

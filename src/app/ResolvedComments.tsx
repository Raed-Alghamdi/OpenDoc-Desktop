import { useState, type ReactNode } from 'react';
import { Button } from './ui';
import { Icon } from './ui/Icon';

/** Resolved comments wait in a group after the open ones, closed until asked for. */
export function ResolvedComments({ count, hold, children }: { count: number; /** Keeps the group open, such as while one of its comments is being edited. */ hold?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  // An emptied group starts closed again.
  if (!count && open) setOpen(false);
  const shown = open || !!hold;
  if (!count) return null;
  return <section className="resolved-comments" aria-label="Resolved comments">
    <Button static className="resolved-comments-toggle" aria-expanded={shown} aria-controls={shown ? 'resolved-comments-list' : undefined} onClick={() => setOpen(!shown)}>
      <Icon name={shown ? 'down' : 'right'} size={12} /><span>Resolved ({count})</span>
    </Button>
    {shown && <div id="resolved-comments-list">{children}</div>}
  </section>;
}

import { useRef } from 'react';
import { Button, Dialog } from './ui';

/** Asked before several unsaved changes are thrown away: nothing brings them back. One change goes without it. */
export function DiscardQuestion({ open, count, onClose, onDiscard, finalFocus }: { open: boolean; count: number; onClose: () => void; onDiscard: () => void; finalFocus: () => HTMLElement | boolean }) {
  const keep = useRef<HTMLButtonElement>(null);
  // Kept while the dialog closes, so that its words do not change on the way out.
  const shown = useRef(count);
  if (open) shown.current = count;
  return <Dialog.Root open={open} onOpenChange={next => { if (!next) onClose(); }}>
    <Dialog.Portal><Dialog.Backdrop className="ui-dialog-backdrop" /><Dialog.Popup role="alertdialog" className="help-dialog create-dialog discard-question" initialFocus={keep} finalFocus={finalFocus}>
      <Dialog.Title>Discard {shown.current} unsaved {shown.current === 1 ? 'change' : 'changes'}?</Dialog.Title>
      <Dialog.Description>What you typed since the last save is lost.</Dialog.Description>
      <div className="dialog-actions"><Dialog.Close render={<Button ref={keep} />}>Keep editing</Dialog.Close><Button className="destructive" onClick={onDiscard}>Discard</Button></div>
    </Dialog.Popup></Dialog.Portal>
  </Dialog.Root>;
}

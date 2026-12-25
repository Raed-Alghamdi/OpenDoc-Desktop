import { useEffect, useRef, useState } from 'react';
import { documentName, formatLabel, type DocumentSummary } from '../shared/types';
import { textLang } from '../shared/language';
import { agentName } from './agentChoice';
import { briefExcerpt, dismissHandoff, type PendingHandoff } from './pendingHandoffStore';
import { CommentTime } from './CommentTime';
import { Button, IconButton } from './ui';
import { Icon } from './ui/Icon';
import './handoffs.css';

/**
 * Creation prompts copied for the user's agent, shown where the work will land until it is done.
 * Arrival is detected from the workspace's live document list, and the end from its status or its quiet (workWatch.ts);
 * the agent itself is never contacted.
 */
export function PendingHandoffs({ handoffs, documents, now, showProject = false }: {
  handoffs: PendingHandoff[]; documents: DocumentSummary[]; now: number;
  /** Library pages span projects, so each card names its destination. */
  showProject?: boolean;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [status, setStatus] = useState('');
  if (!handoffs.length) return <span className="sr-only" role="status">{status}</span>;
  function dismiss(handoff: PendingHandoff) {
    // Keep keyboard focus in the list, or hand it to the page's Create action when the list empties.
    const cards = [...list.current?.querySelectorAll<HTMLElement>('.handoff-card') ?? []];
    const index = cards.findIndex(card => card.dataset.handoff === handoff.id);
    const next = cards[index + 1] ?? cards[index - 1];
    dismissHandoff(handoff.id);
    setStatus('Dismissed.');
    requestAnimationFrame(() => (next ?? document.querySelector<HTMLElement>('.library-heading .primary'))?.focus());
  }
  return <section className="handoff-pending" aria-label="Waiting for your agent">
    <ul ref={list}>{handoffs.map(handoff => <HandoffCard key={handoff.id} handoff={handoff} now={now} showProject={showProject} onDismiss={() => dismiss(handoff)} onStatus={setStatus}
      document={handoff.documentId ? documents.find(document => document.id === handoff.documentId) : undefined} />)}</ul>
    <span className="sr-only" role="status">{status}</span>
  </section>;
}

function HandoffCard({ handoff, document, now, showProject, onDismiss, onStatus }: {
  handoff: PendingHandoff; document?: DocumentSummary; now: number; showProject: boolean; onDismiss: () => void; onStatus: (text: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 4000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  useEffect(() => { if (manual) { field.current?.focus(); field.current?.select(); } }, [manual]);
  async function copy() {
    try { await navigator.clipboard.writeText(handoff.prompt); setCopied(true); setManual(false); onStatus('Prompt copied. Paste it into your agent.'); }
    catch { setManual(true); }
  }
  // A new document appears seconds after the request; the card says ready when the agent is done with it.
  const state = !document ? 'waiting' : !handoff.settledAt ? 'writing' : document.status === 'error' ? 'attention' : 'ready';
  // Cards stored by an older version, and copied prompts, do not say who got them.
  const sentTo = handoff.sentTo === 'claude' || handoff.sentTo === 'codex' ? agentName(handoff.sentTo) : undefined;
  const excerpt = briefExcerpt(handoff.brief);
  const details = [formatLabel(handoff.format), handoff.themeName, handoff.templateName && `${handoff.templateName} template`, showProject && (handoff.projectName ?? 'Project to be chosen')].filter(Boolean) as string[];
  const titleId = `handoff-title-${handoff.id}`;
  const name = document && <bdi lang={textLang(documentName(document), document.language)}>{documentName(document)}</bdi>;
  const [happened, at] = state === 'waiting' ? [sentTo ? `Sent to ${sentTo}` : 'Copied', handoff.sentAt ?? handoff.copiedAt]
    : state === 'writing' ? ['Started', handoff.resolvedAt!] : ['Finished', handoff.settledAt!];
  return <li className="handoff-card" data-handoff={handoff.id} data-state={state} tabIndex={-1} aria-labelledby={titleId}>
    <span className="handoff-card-mark" aria-hidden="true">{state === 'ready' ? <Icon name="check" size={14} /> : state === 'attention' ? '!' : <span className="handoff-card-pulse" />}</span>
    <div className="handoff-card-body">
      <p className="handoff-card-status" id={titleId}>{state === 'ready' ? <>Ready: {name}</> : state === 'attention' ? <>{name} needs attention</>
        : state === 'writing' ? <>{sentTo ?? 'Your agent'} is writing {name}</> : `Waiting for ${sentTo ?? 'your agent'}`}</p>
      {/* The brief keeps its own direction but starts where the card's title does, as card titles do. */}
      {state === 'waiting' && <p className="handoff-card-brief">{excerpt ? <bdi dir="auto" lang={textLang(excerpt)}>{excerpt}</bdi> : `A new ${handoff.format} with no brief`}</p>}
      <p className="handoff-card-meta">{state === 'attention' ? 'Its latest version has an error. Ask your agent to fix it.' : <>
        {state === 'writing' ? 'It updates here as your agent works' : details.map((detail, index) => <span key={detail}>{index > 0 && <span aria-hidden="true"> · </span>}<bdi>{detail}</bdi></span>)}
        <span aria-hidden="true"> · </span>{happened} <CommentTime value={new Date(at).toISOString()} now={now} /></>}</p>
      {manual && <>
        <p className="comment-error" role="alert">Copying isn’t available here. Select the prompt and copy it manually.</p>
        <textarea ref={field} className="prompt-example handoff-card-prompt" aria-label="Prompt for your agent" readOnly rows={6} value={handoff.prompt} />
      </>}
    </div>
    <div className="handoff-card-actions">
      {document ? <Button className={state === 'writing' ? 'handoff-open' : 'primary handoff-open'} render={<a href={`#document/${document.id}`} />} nativeButton={false}>Open</Button>
        : <Button className="text-button" onClick={() => void copy()}><Icon name={copied ? 'check' : 'copy'} size={14} />{copied ? 'Copied' : sentTo ? 'Copy prompt' : 'Copy prompt again'}</Button>}
      <IconButton label="Dismiss" onClick={onDismiss}><Icon name="close" size={15} /></IconButton>
    </div>
  </li>;
}

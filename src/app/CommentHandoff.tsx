import { useEffect, useRef, useState } from 'react';
import { withAppCommand } from './agentPrompts';
import { AgentSendButton, AgentSetupLine, useAgents, useAgentSend } from './AgentSend';
import { desktopBridge, type AgentApp } from './desktopBridge';
import { Button, useNotifications } from './ui';
import { Icon } from './ui/Icon';

/** Comments are applied by the user's own agent; this footer starts it with a ready prompt, or hands the prompt over. */
export function CommentHandoff({ openCount, prompt, connected = true, onHandedOver }: { openCount: number; prompt: string; connected?: boolean; onHandedOver?: () => void }) {
  const [copied, setCopied] = useState(false);
  const [sentTo, setSentTo] = useState('');
  const [manual, setManual] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const { agents, chosen } = useAgents(true);
  const { sending, error, send, clear } = useAgentSend();
  const notifications = useNotifications();
  const sendable = agents.length > 0;
  const text = desktopBridge() ? withAppCommand(prompt) : prompt;
  const count = `${openCount} open ${openCount === 1 ? 'comment' : 'comments'}`;

  useEffect(() => { setCopied(false); setSentTo(''); clear(); }, [prompt, openCount]);
  useEffect(() => {
    if (!copied && !sentTo) return;
    const timer = window.setTimeout(() => { setCopied(false); setSentTo(''); }, 4000);
    return () => window.clearTimeout(timer);
  }, [copied, sentTo]);
  useEffect(() => { if (manual) { field.current?.focus(); field.current?.select(); } }, [manual]);

  async function copy() {
    clear(); setSentTo('');
    try { await navigator.clipboard.writeText(text); setCopied(true); setManual(false); onHandedOver?.(); }
    catch { setManual(true); }
  }
  async function sendTo(agent: AgentApp) {
    setCopied(false);
    if (!await send(agent, text)) return;
    chosen(agent.id);
    onHandedOver?.();
    setSentTo(agent.name); setManual(false);
    notifications.success(`Sent ${openCount === 1 ? 'the comment' : `${openCount} comments`} to ${agent.name}. Follow along in your terminal.`);
  }
  // A second press right after the first would start a second agent on the same comments.
  const hint = !connected ? 'Connection lost. Try again when OpenDoc is back.' : sentTo ? `Just sent to ${sentTo}.` : undefined;

  return <div className="comment-handoff" data-sendable={sendable || undefined}>
    <div className="comment-handoff-row">
      <span className="comment-handoff-status" aria-hidden={copied || undefined}>{copied ? 'Prompt copied' : sentTo ? `Sent to ${sentTo}` : count}</span>
      <div className="comment-handoff-actions">
        <Button className="comment-handoff-copy" onClick={() => void copy()}><Icon name={copied ? 'check' : 'copy'} size={14} />{sendable ? 'Copy prompt' : 'Copy prompt for your agent'}</Button>
        <AgentSendButton agents={agents} sending={sending} hint={hint} className="comment-handoff-send" onSend={agent => void sendTo(agent)} />
      </div>
    </div>
    {/* Gives way to what matters more: an error, the manual copy, a lost connection. */}
    {connected && !error && !manual && <AgentSetupLine agent={agents[0]} />}
    <span className="sr-only" role="status">{copied ? 'Prompt copied. Paste it into your agent.' : ''}</span>
    {error && <p className="comment-error" role="alert">{error}</p>}
    {manual && <>
      <p className="comment-error" role="alert">Copying isn’t available here. Select the prompt and copy it manually.</p>
      <textarea ref={field} className="prompt-example comment-handoff-prompt" aria-label="Prompt for your agent" onCopy={onHandedOver} readOnly rows={text.split('\n').length + 1} value={text} />
    </>}
  </div>;
}

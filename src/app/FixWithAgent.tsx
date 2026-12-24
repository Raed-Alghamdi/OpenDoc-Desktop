import { useState } from 'react';
import type { DocumentFormat } from '../shared/types';
import { AgentSendButton, useAgents, useAgentSend } from './AgentSend';
import { fixDocumentPrompt, withAppCommand } from './agentPrompts';
import { desktopBridge } from './desktopBridge';
import { Button } from './ui';
import { Icon } from './ui/Icon';

/** Under a build or validation error, which a person cannot act on: the same Send and Copy pair as comments have. */
export function FixWithAgent({ id, name, format, error, connected }: { id: string; name: string; format: DocumentFormat; error: string; connected: boolean }) {
  const { agents, chosen } = useAgents(true);
  const { sending, error: problem, send } = useAgentSend();
  const [said, setSaid] = useState<'' | 'copied' | 'manual'>('');
  const prompt = fixDocumentPrompt({ id, name, format, error });
  const text = desktopBridge() ? withAppCommand(prompt) : prompt;
  const copy = () => void navigator.clipboard.writeText(text).then(() => setSaid('copied'), () => setSaid('manual'));
  return <div className="render-fix" data-starts-change>
    <span>Ask your agent to fix it.</span>
    <Button onClick={copy}><Icon name={said === 'copied' ? 'check' : 'copy'} size={14} />{said === 'copied' ? 'Copied' : agents.length ? 'Copy prompt' : 'Copy prompt for your agent'}</Button>
    <AgentSendButton agents={agents} sending={sending} hint={connected ? undefined : 'Connection lost. Try again when OpenDoc is back.'}
      onSend={agent => void send(agent, text).then(sent => { if (sent) chosen(agent.id); })} />
    <span className="sr-only" role="status">{said === 'copied' ? 'Prompt copied. Paste it into your agent.' : ''}</span>
    {problem && <p role="alert">{problem}</p>}
    {said === 'manual' && <><p role="alert">Copying isn’t available here. Select the prompt and copy it manually.</p>
      <textarea className="prompt-example" aria-label="Prompt for your agent" readOnly rows={6} value={text} /></>}
  </div>;
}

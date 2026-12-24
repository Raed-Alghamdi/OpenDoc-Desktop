import { useCallback, useEffect, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { orderAgents, rememberAgent, rememberedAgent } from './agentChoice';
import { desktopBridge, type AgentApp } from './desktopBridge';
import { Button, HintButton, IconButton } from './ui';
import { Icon } from './ui/Icon';
import './agent-send.css';

// "Send to Claude Code": the desktop app starts the user's agent in their terminal with the prompt already sent. The browser
// edition has no such call, and neither has a computer where no agent can be started: both keep copying.

// What the last question answered, so a dialog opened again does not change its buttons a moment after it appears.
let known: AgentApp[] = [];

/** The agents that can be started, asked again when `active` turns on and when the window is returned to. */
export function useAgents(active: boolean) {
  const [agents, setAgents] = useState(known);
  const [last, setLast] = useState(rememberedAgent);
  useEffect(() => {
    const bridge = typeof window === 'undefined' ? undefined : desktopBridge();
    if (!active || !bridge?.agentApps || !bridge.sendToAgent) return;
    let stopped = false;
    const ask = () => void bridge.agentApps!().then(next => { known = next; if (!stopped) setAgents(next); }, () => {});
    setLast(rememberedAgent());
    ask();
    window.addEventListener('focus', ask);
    return () => { stopped = true; window.removeEventListener('focus', ask); };
  }, [active]);
  const chosen = useCallback((id: AgentApp['id']) => { rememberAgent(id); setLast(id); }, []);
  return { agents: orderAgents(agents, last), chosen };
}

/** One send at a time, with what went wrong. `send` resolves true when the agent was started. */
export function useAgentSend() {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const send = useCallback(async (agent: AgentApp, prompt: string) => {
    if (busy.current) return false;
    busy.current = true; setSending(true); setError('');
    try {
      // Called at once, while the click or key press still counts.
      const result = await desktopBridge()!.sendToAgent!({ app: agent.id, prompt });
      if (!result.ok) setError(result.message);
      return result.ok;
    } catch {
      setError(`${agent.name} could not be started. Copy the prompt instead.`);
      return false;
    } finally { busy.current = false; setSending(false); }
  }, []);
  const clear = useCallback(() => setError(''), []);
  return { sending, error, send, clear };
}

/** "Send to …" for the first agent, and a small menu with the others beside it. */
export function AgentSendButton({ agents, sending, hint, shortcut, className = '', onSend }: {
  agents: AgentApp[];
  sending: boolean;
  /** Why it cannot be sent now; the button stays reachable and says so. */
  hint?: string;
  /** The keys that send from the surrounding dialog, shown on the button. */
  shortcut?: string;
  className?: string;
  onSend: (agent: AgentApp) => void;
}) {
  const [first, ...others] = agents;
  if (!first) return null;
  const unavailable = sending || Boolean(hint);
  return <span className="agent-send" data-split={others.length > 0 || undefined}>
    <HintButton className={`primary agent-send-main ${className}`} hint={hint} disabled={unavailable} focusableWhenDisabled
      aria-keyshortcuts={shortcut ? 'Control+Enter Meta+Enter' : undefined} onClick={() => onSend(first)}>
      <Icon name="arrow" size={14} /><span>{sending ? 'Sending…' : `Send to ${first.name}`}</span>
      {shortcut && <kbd aria-hidden="true">{shortcut}</kbd>}
    </HintButton>
    {others.length > 0 && <Menu.Root>
      <Menu.Trigger render={<IconButton label="Choose another agent" className={`primary agent-send-more ${className}`} disabled={unavailable} focusableWhenDisabled />}><Icon name="down" size={14} /></Menu.Trigger>
      <Menu.Portal><Menu.Positioner className="ui-positioner" sideOffset={6} align="end"><Menu.Popup className="ui-menu-popup">
        {others.map(agent => <Menu.Item key={agent.id} className="ui-menu-item" onClick={() => onSend(agent)}><Icon name="arrow" size={16} /><span>Send to {agent.name}</span></Menu.Item>)}
      </Menu.Popup></Menu.Positioner></Menu.Portal>
    </Menu.Root>}
  </span>;
}

/** One quiet line when the app has not set OpenDoc up in the agent the button names. Sending works without it. */
export function AgentSetupLine({ agent }: { agent: AgentApp | undefined }) {
  if (!agent || agent.connected) return null;
  return <p className="agent-setup">
    <span>OpenDoc isn’t set up in {agent.name} yet. Sending still works.</span>
    {desktopBridge()?.connectAiApps && <Button className="text-button" onClick={() => void desktopBridge()!.connectAiApps!()}>Connect AI apps…</Button>}
  </p>;
}

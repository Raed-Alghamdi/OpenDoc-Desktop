import type { AgentApp } from './desktopBridge';

/** The agent sent to last is offered first; a view preference of one person, like the waiting cards. */
const storageKey = 'opendoc:agent';

export function rememberedAgent(): string | null {
  try { return localStorage.getItem(storageKey); } catch { return null; }
}
export function rememberAgent(id: AgentApp['id']) {
  try { localStorage.setItem(storageKey, id); } catch { /* A convenience only. */ }
}

/** The one the button names (the last used while it can still be started, else the first), then the others. */
export function orderAgents(agents: readonly AgentApp[], last: string | null): AgentApp[] {
  const chosen = agents.find(agent => agent.id === last);
  return chosen ? [chosen, ...agents.filter(agent => agent !== chosen)] : [...agents];
}

export const agentName = (id: AgentApp['id']) => (id === 'codex' ? 'Codex' : 'Claude Code');

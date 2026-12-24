import { useEffect, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { api } from './api';
import type { FillPreset } from './FillTemplateDialog';
import { canFillByHand, type TemplateItem } from '../shared/templates';
import { textLang } from '../shared/language';
import { desktopBridge } from './desktopBridge';
import { chooseFirstDocument, takeFocusRequest } from './firstDocumentChoice';
import type { DocumentFormat } from '../shared/types';
import { Button, IconButton } from './ui';
import { Icon } from './ui/Icon';
import './first-document.css';

/**
 * Whether the app was asked for its agents and found none; null until it has answered, so that the two buttons do not
 * change places under the pointer. False in the browser edition, which cannot ask.
 */
function useNoAgent() {
  const [none, setNone] = useState<boolean | null>(() => desktopBridge()?.agentApps ? null : false);
  useEffect(() => {
    let stopped = false;
    const ask = () => void desktopBridge()?.agentApps?.().then(agents => { if (!stopped) setNone(!agents.length); }, () => { if (!stopped) setNone(false); });
    ask();
    window.addEventListener('focus', ask); // one may have been installed meanwhile
    return () => { stopped = true; window.removeEventListener('focus', ask); };
  }, []);
  return none;
}

/** The layouts of this format that can be filled in by hand (`templateHand`); null until the service has answered. */
function useHandTemplates(format: DocumentFormat, wanted: boolean) {
  const [items, setItems] = useState<TemplateItem[] | null>(null);
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    void api<TemplateItem[]>('/api/templates', { signal: controller.signal })
      .then(next => setItems(next), () => { if (!controller.signal.aborted) setItems([]); });
    return () => controller.abort();
  }, [wanted]);
  return items?.filter(item => item.hand && canFillByHand(item.hand) && (item.descriptor.documentFormat ?? 'document') === format) ?? null;
}

/**
 * "Make your first document": describe it to the agent, or fill in a template by hand. It stays mounted while hidden, so
 * that what closing it says is heard.
 */
export function FirstDocument({ shown, examples, format, connected, onDescribe, onFill, onTemplates }: {
  shown: boolean; examples: string; format: DocumentFormat; connected: boolean; onDescribe: () => void;
  onFill?: (preset: FillPreset) => void; onTemplates: () => void;
}) {
  const [said, setSaid] = useState('');
  const noAgent = useNoAgent();
  const templates = useHandTemplates(format, shown && connected);
  const app = desktopBridge();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (heading.current && takeFocusRequest()) heading.current.focus(); });
  function close() {
    chooseFirstDocument('closed');
    setSaid(app ? 'Closed. Help, Getting Started shows it again.' : 'Closed.');
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.library-heading [data-create-trigger]')?.focus());
  }
  const describe = <Button key="describe" className={noAgent ? '' : 'primary'} disabled={!connected} onClick={onDescribe}>Describe a {format}…</Button>;
  const template = <Menu.Root key="template">
    <Menu.Trigger render={<Button className={noAgent ? 'primary' : ''} disabled={!connected} />}>Fill in a template<Icon name="down" size={14} /></Menu.Trigger>
    <Menu.Portal><Menu.Positioner className="ui-positioner" sideOffset={6} align="start"><Menu.Popup className="ui-menu-popup first-document-templates">
      {templates === null && <Menu.Item className="ui-menu-item" disabled>Loading templates…</Menu.Item>}
      {templates?.map(item => <Menu.Item key={item.id} className="ui-menu-item" onClick={() => onFill?.({ template: { id: item.id, name: item.descriptor.name, format }, hand: item.hand! })}>
        <Icon name={format === 'presentation' ? 'monitor' : 'document'} size={16} /><span dir="auto" lang={textLang(item.descriptor.name)}>{item.descriptor.name}</span>
      </Menu.Item>)}
      <Menu.Item className="ui-menu-item" onClick={onTemplates}><Icon name="arrow" size={16} />See all templates</Menu.Item>
    </Menu.Popup></Menu.Positioner></Menu.Portal>
  </Menu.Root>;
  return <>
    {shown && noAgent !== null && <section className="first-document" aria-labelledby="first-document-title">
      <div className="first-document-words">
        <h2 id="first-document-title" ref={heading} tabIndex={-1}>Make your first {format}</h2>
        <p>{noAgent ? 'OpenDoc found no AI app it can start. Fill in a template yourself, or describe what you need and give the request to your AI app.'
          : 'Describe what you need and your AI app writes it, or fill in a template yourself.'} {examples}</p>
      </div>
      <div className="first-document-actions">
        {noAgent ? [template, describe] : [describe, template]}
        {noAgent && app?.connectAiApps && <Button className="text-button" onClick={() => void app.connectAiApps!()}>About AI apps…</Button>}
      </div>
      <IconButton label="Close" className="first-document-close" onClick={close}><Icon name="close" size={15} /></IconButton>
    </section>}
    <span className="sr-only" role="status">{said}</span>
  </>;
}

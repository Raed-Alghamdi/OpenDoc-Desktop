import { useEffect, useState } from 'react';
import { textLang } from '../shared/language';
import { api } from './api';

// Two libraries look alike, so the sidebar says whose this is: the workspace's folder name.

let known = ''; // the sidebar goes away while a document is read, and must not come back without the name

export function WorkspaceName() {
  const [name, setName] = useState(known);
  useEffect(() => {
    let stopped = false;
    void api<{ name: string }>('/api/workspace').then(workspace => {
      known = workspace.name;
      if (!stopped) setName(known);
    }).catch(() => { /* Without the service there is nothing to name; the connection banner says so. */ });
    return () => { stopped = true; };
  }, []);
  return name ? <p className="workspace-name" title={name}><span className="sr-only">Workspace: </span><bdi lang={textLang(name)}>{name}</bdi></p> : null;
}

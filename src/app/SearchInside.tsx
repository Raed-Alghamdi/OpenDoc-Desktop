import { useEffect, useId, useState } from 'react';
import type { Project } from '../shared/projects';
import { minimumQuery, queryLimit, type SearchAnswer, type SearchResult } from '../shared/search';
import { textLang } from '../shared/language';
import { foldText } from '../shared/textMatch';
import { api } from './api';
import { Icon } from './ui/Icon';
import './search-inside.css';

/** A pause in typing before the search is asked for, and how long it may take before the page says it is searching. */
const pause = 200, noticeable = 400;
/** The longest list of IDs put in the address. A server refuses a request whose headers pass 16 KB. */
const onlyLimit = 8000;
const searchField = '.documents-content .search-field input, .project-documents .search-field input';

export interface InsideSearch {
  /** The words being looked for, or '' when the search field asks for nothing. */
  query: string;
  /** The last answer, with the words it answered and whether filters narrowed it. It stays while the next is on its way. */
  found?: { query: string; narrowed: boolean; answer: SearchAnswer };
  failure?: string;
  searching: boolean;
}

/**
 * The words inside documents, for what the search field holds. `changed` is the library, so a new render or a delete asks
 * again. `only` names the documents the page's filters leave, when they leave some out. An answer that comes after the
 * field has moved on is dropped.
 */
export function useInsideSearch(value: string, projectId: string | undefined, changed: unknown, offline: boolean, only?: string[]): InsideSearch {
  const list = only?.map(encodeURIComponent).join(',');
  const narrowed = list !== undefined && list.length <= onlyLimit ? `&only=${list}` : '';
  const text = value.trim();
  const query = [...foldText(text).folded.trim()].length >= minimumQuery ? text : '';
  const [result, setResult] = useState<{ projectId?: string; query: string; narrowed: boolean; answer?: SearchAnswer; failure?: string }>();
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    if (!query || query.length > queryLimit) { setResult(undefined); return; }
    const controller = new AbortController();
    let slow: ReturnType<typeof setTimeout> | undefined;
    const wait = setTimeout(() => {
      slow = setTimeout(() => setSearching(true), noticeable);
      const done = (next: { answer?: SearchAnswer; failure?: string }) => {
        if (controller.signal.aborted) return;
        clearTimeout(slow); setSearching(false); setResult({ projectId, query, narrowed: only !== undefined, ...next });
      };
      api<SearchAnswer>(`/api/search?q=${encodeURIComponent(query)}${projectId ? `&project=${projectId}` : ''}${narrowed}`, { signal: controller.signal })
        .then(answer => done({ answer }), error => done({ failure: (error as Error).message }));
    }, pause);
    return () => { controller.abort(); clearTimeout(wait); clearTimeout(slow); setSearching(false); };
  }, [query, projectId, changed, offline, narrowed]);
  const current = query && result?.projectId === projectId ? result : undefined;
  return { query, searching, failure: current?.failure, found: current?.answer && { query: current.query, narrowed: current.narrowed, answer: current.answer } };
}

/** What the library shows of its documents, so that only a change worth searching again asks again. */
export const searchedAgain = (documents: { id: string; name?: string; projectId?: string | null; status: string; artifact?: { hash: string } | null }[]) =>
  documents.map(document => `${document.id} ${document.name} ${document.projectId} ${document.artifact?.hash ?? document.status}`).join('\n');

/** The reader opens at the page, with its find bar on the words where it has one. */
export const resultHref = (id: string, query: string, page: number) => `#document/${id}?${new URLSearchParams({ find: query, page: String(page) })}`;

const counted = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function Result({ result, query, project }: { result: SearchResult; query: string; project?: string }) {
  const id = useId();
  const [snippet] = result.snippets;
  const line = snippet?.parts.map(part => part.text).join('') ?? '';
  const presentation = result.format === 'presentation';
  return <li>
    <a className="inside-result" href={resultHref(result.id, query, snippet?.page ?? 1)} aria-labelledby={`${id}-name ${id}-about`} aria-describedby={`${id}-line`}>
      <span className="inside-icon"><Icon name={presentation ? 'monitor' : 'document'} size={18} /></span>
      <span className="inside-about">
        <span className="inside-name" id={`${id}-name`} title={result.name}><bdi lang={textLang(result.name)}>{result.name}</bdi></span>
        <span className="card-meta" id={`${id}-about`}>
          <span>{presentation ? 'Presentation' : 'Document'}</span>
          <span>{counted(result.matches, 'match', 'matches')}</span>
          <span>{presentation ? 'Slide' : 'Page'} {snippet?.page ?? 1}</span>
          {project && <span className="inside-project" title={project}><bdi lang={textLang(project)}>{project}</bdi></span>}
        </span>
        <span className="inside-line" id={`${id}-line`} dir="auto" lang={textLang(line)}>{snippet?.parts.map((part, index) => part.match ? <mark key={index}>{part.text}</mark> : part.text)}</span>
      </span>
    </a>
  </li>;
}

/**
 * The documents whose words match, under the ones whose names do. `keep` applies the page's filters; `projects` names each
 * result's project, on pages that show more than one.
 */
export function InsideResults({ search, keep, projects }: { search: InsideSearch; keep: (id: string) => boolean; projects?: Project[] }) {
  const heading = useId();
  const { query, found, failure, searching } = search;
  if (!query) return null;
  const results = found?.answer.results.filter(result => keep(result.id)) ?? [];
  const { rendering = 0, failed = 0 } = found?.answer.unsearched ?? {};
  const status = query.length > queryLimit ? `Use ${queryLimit} characters or fewer to search inside documents.`
    : searching ? 'Searching…'
    : failure ? `Couldn’t search inside documents. ${failure}`
    : !found ? ''
    : !results.length && found.answer.total > found.answer.results.length ? `None of the first ${found.answer.results.length} documents found match the filters. Add more words to narrow the search.`
    : !results.length ? found.narrowed || found.answer.results.length ? `No document matching the filters contains “${found.query}”.` : `No document contains “${found.query}”.`
    : found.answer.total > found.answer.results.length ? `Showing ${results.length} of ${found.answer.total} documents. Add more words to narrow the search.`
    : `Found in ${counted(results.length, 'document')}`;
  // The section keeps its status in the page before there is anything to say, so the first answer is announced too.
  return <section className="inside-search" aria-labelledby={status ? heading : undefined} data-empty={!status || undefined}>
    <h2 id={heading} hidden={!status}>Inside documents</h2>
    <p className="inside-status" role="status">{status}</p>
    {!failure && results.length > 0 && <ul className="inside-list">{results.map(result => <Result key={result.id} result={result} query={found!.query} project={projects?.find(project => project.id === result.projectId)?.name} />)}</ul>}
    {!failure && !searching && rendering > 0 && <p className="inside-note">{counted(rendering, 'document is', 'documents are')} still rendering and will be searched when ready.</p>}
    {!failure && failed > 0 && <p className="inside-note">{counted(failed, 'document')} could not be searched.</p>}
  </section>;
}

/** Puts the cursor in the library's search field with its text selected, going to Documents first where there is none. */
export function searchLibrary(openDocuments: () => void) {
  const focus = () => {
    const field = document.querySelector<HTMLInputElement>(searchField);
    field?.focus(); field?.select();
    return Boolean(field);
  };
  if (focus()) return;
  openDocuments();
  // The page draws after the address changes: wait for its field, and give up if it never comes.
  let tries = 0;
  const later = () => { if (!focus() && ++tries < 60) requestAnimationFrame(later); };
  requestAnimationFrame(later);
}

import type { IncomingMessage, ServerResponse } from 'node:http';
import { validId } from './render';
import { searchDocuments, type Searchable } from './search';
import { queryLimit } from '../shared/search';

type Send = (res: ServerResponse, value: unknown, status?: number) => void;

/** `GET /api/search?q=&project=`: the words inside every rendered document. A read, so a read-only workspace answers it too. */
export function handleSearchRequest(states: () => Iterable<Searchable>, req: IncomingMessage, res: ServerResponse, url: URL, json: Send): boolean {
  if (url.pathname !== '/api/search' || req.method !== 'GET') return false;
  const query = url.searchParams.get('q') ?? '', project = url.searchParams.get('project') || undefined;
  if (query.length > queryLimit) json(res, { error: `Search for ${queryLimit} characters or fewer.` }, 400);
  else if (project && !validId(project)) json(res, { error: 'Unknown project.' }, 400);
  else json(res, searchDocuments(states(), query, project));
  return true;
}

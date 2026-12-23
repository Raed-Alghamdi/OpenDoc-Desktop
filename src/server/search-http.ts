import type { IncomingMessage, ServerResponse } from 'node:http';
import { validId } from './render';
import { searchDocuments, type Searchable } from './search';
import { queryLimit } from '../shared/search';

type Send = (res: ServerResponse, value: unknown, status?: number) => void;

/**
 * `GET /api/search?q=&project=&only=`: the words inside every rendered document. `only` is a list of IDs with commas
 * between, for a page whose filters leave some documents out. A read, so a read-only workspace answers it too.
 */
export function handleSearchRequest(states: () => Iterable<Searchable>, req: IncomingMessage, res: ServerResponse, url: URL, json: Send): boolean {
  if (url.pathname !== '/api/search' || req.method !== 'GET') return false;
  const query = url.searchParams.get('q') ?? '', project = url.searchParams.get('project') || undefined;
  if (query.length > queryLimit) json(res, { error: `Search for ${queryLimit} characters or fewer.` }, 400);
  else if (project && !validId(project)) json(res, { error: 'Unknown project.' }, 400);
  else {
    const only = url.searchParams.get('only');
    json(res, searchDocuments(states(), query, project, only === null ? undefined : new Set(only.split(','))));
  }
  return true;
}

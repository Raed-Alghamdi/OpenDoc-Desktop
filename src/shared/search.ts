import type { DocumentFormat } from './types';

/** The search inside all documents: `GET /api/search` and `opendoc documents search` answer with these. */
export const minimumQuery = 2;
export const queryLimit = 200;

export interface SearchSnippet {
  page: number;
  blockId: string;
  /** One line of the text around a match, in plain text; `match` marks what was searched for. */
  parts: { text: string; match?: true }[];
}
export interface SearchResult { id: string; name: string; format: DocumentFormat; projectId: string | null; matches: number; snippets: SearchSnippet[] }
export interface SearchAnswer {
  /** At most 50 documents; `total` counts them all. */
  results: SearchResult[];
  total: number;
  /** Documents with no render to look in: still rendering, or one that fails. */
  unsearched: { rendering: number; failed: number };
}

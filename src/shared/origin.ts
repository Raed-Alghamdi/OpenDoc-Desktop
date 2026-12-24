/**
 * Since when an ID is a document's, and which one it was before that, until it went to Trash (`from`). OpenDoc notes this when
 * it creates, deletes or restores a document. The times are those of the file system, as of the folders (document-made.ts).
 */
export interface DocumentOrigin { since: number; from?: { id: string; until: number; origin?: DocumentOrigin } }

/** Was a folder of that ID, made at that time, this document's? Not when it was another one's by what is noted. */
export function had({ id, origin }: { id: string; origin?: DocumentOrigin }, folder: { id: string; made: number }): boolean {
  const from = origin?.from;
  return (folder.id === id && folder.made >= (origin?.since ?? 0)) || (!!from && folder.made <= from.until && had(from, folder));
}

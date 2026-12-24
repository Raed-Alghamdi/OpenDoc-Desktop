/**
 * Since when an ID is a document's, and when its folder was made then. For one that comes back from Trash also what it was
 * before (`from`). OpenDoc notes this when it creates, deletes or restores a document. The times are those of the file system,
 * as of the folders (document-made.ts).
 */
export interface DocumentOrigin { since: number; made?: number; from?: FormerDocument }
/** Until when it had that ID. In a copy of the workspace the folders of others in Trash may be from that time too (`others`). */
export interface FormerDocument { id: string; until: number; origin?: DocumentOrigin; others?: number[] }

/** Was a folder of that ID, made at that time, this document's? Not when it was another one's by what is noted. */
export function had({ id, origin }: { id: string; origin?: DocumentOrigin }, folder: { id: string; made: number }): boolean {
  const { since = 0, made, from } = origin ?? {};
  return (folder.id === id && (folder.made >= since || folder.made === made))
    || (!!from && folder.made <= from.until && !from.others?.includes(folder.made) && had(from, folder));
}

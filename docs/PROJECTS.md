# Projects

A workspace contains projects, and every newly created document must have a project. A new workspace starts with **Getting started** and the **Welcome to OpenDoc** document and welcome presentation. Paths in this guide refer to the workspace root; the installed guide itself lives in `node_modules/opendoc/docs`.

## In the app

Use the **+ beside Projects in the sidebar** to create a project. A name is required; default themes are optional. Choose a project in the sidebar to create and find its documents. **Documents** shows all documents across the workspace, with project links beneath their previews. There is no separate projects overview page. On narrow screens, **Open sidebar** reveals the full project list and creation button. **Project settings** changes its name and its default themes: **Default theme for documents** and **Default theme for presentations**. A project with paired themes, such as a reports theme and a presentations theme, can start each format from its own design. The theme pickers show each theme's folder after its name. **Move to project** changes an existing document’s membership. A project can be deleted only when it has no documents.

**Create document** and **Create presentation** prepare an agent prompt starting from the current project and its default theme for that format; the dialog's **Project**, **Theme**, and **Template** choices can change them before copying (see [Create in the app](WORKSPACE.md#create-in-the-app)). If that default theme has been removed, the dialog says so and the prompt leaves the choice to the agent. A template’s **Use with your agent** and theme-based creation carry the selected layout or theme in the prompt. The agent follows [opendoc-create](../.agents/skills/opendoc-create/SKILL.md), resolves any missing project from the brief or current context, and asks when a meaningful design preference is unclear. Naming the skill is optional. Creation requires project membership; the CLI uses an explicit theme override, then the project default for the new item's format, then Neutral. A presentation template counts as a presentation. Those fallbacks apply after the agent resolves the user's direction. Explicitly requested starter examples retain their own fallback themes. Changing a project default applies to future work. Moving a document or presentation keeps its existing theme. A theme's details page lists the projects using it as a default and for which formats.

Switch between **Gallery** and **List** beside the document count in Documents or any project. List shows a compact first-page PDF thumbnail, name, document details, and a project link in Documents. The browser remembers one shared view preference. Switching views preserves the current search.

The **…** menu on every card or list row offers **Rename**, **Duplicate**, **Move to project…**, and **Delete**. These actions also appear in the reader’s **Document options** menu. Rename changes the library name; the PDF title stays authored in source. Duplicate copies saved source, local media, and feedback into the same project, rebinding supplied template instance IDs and local data paths. It does not include unsaved browser drafts. Delete asks for confirmation, moves the document to Trash and shows an **Undo** notification. Its saved folder and receipt remain in `.opendoc/trash/<restore-id>/`; existing PDF exports remain in `output/`.

**Trash**, the last entry of the sidebar's library list (**View → Trash** in the desktop app), lists deleted documents and presentations, the most recently deleted first, with each one's name, type, project and when it was deleted. **Restore** puts it back where it was, with its comments, history, status and tags, and the notice offers **Open**. Restore never overwrites a document and never invents a project: if the project has been deleted, you choose another one or none, and if a newer document uses the same ID, the restored one takes a free ID (such as `proposal-2`) and both are kept. A damaged entry is listed with its problem and can't be restored from the page. A read-only workspace shows Trash without **Restore**. Nothing in Trash is deleted for good. A link to a document that is open or bookmarked and has been deleted says so and offers **Open Trash**.

Opening a document hides the workspace sidebar and gives the reader the full window. The header’s back arrow returns to the project, Documents, or other workspace view you opened from and restores navigation. A directly opened document returns to its project, or Documents if it has no project. The same pattern applies on mobile.

If files from an older workspace have no assignment, **Documents** keeps them accessible and offers **Choose a project** beneath each unassigned document. OpenDoc does not invent a replacement project or silently discard these files.

## Search

The search field on **Documents**, **Presentations** and a project's page filters by name, project and tag, and under those matches **Inside documents** lists what contains the words: the name, whether it is a document or a presentation, the line around the first match with the words marked, how many matches there are and the page or slide. Choosing one opens it there. Documents and Presentations search both formats across the workspace; a project searches its own. In the desktop app, **Edit → Search All Documents…** (`Ctrl+Shift+F`, `Cmd+Shift+F` on macOS) goes to the field from anywhere and selects what it holds.

The search starts at two characters. Case, accents and Arabic vowel marks and letter forms do not matter. It reads each document's last good render, so a document that is still rendering, or has never rendered, is counted under the results instead. As in Find in a document, a match cannot run from one block, table cell or list item into the next. At most 50 documents are listed, those with most matches first.

## Local files

`projects.json` owns project names, optional default themes, document assignments, and optional library names:

```json
{
  "version": 1,
  "projects": [
    { "id": "getting-started", "name": "Getting started", "defaultTheme": "neutral" }
  ],
  "assignments": { "welcome": "getting-started" },
  "names": { "welcome": "Workspace guide" }
}
```

`defaultTheme` is the default for new documents, and for presentations too unless `defaultPresentationTheme` is present. OpenDoc writes `defaultPresentationTheme` only when the presentation default differs, so a project with one shared default keeps the file shape that older OpenDoc versions read. A `null` presentation default means presentations have no default, even when documents have one. Earlier OpenDoc versions report a `projects.json` containing `defaultPresentationTheme` as invalid; set both formats to the same theme before opening the workspace with one. A removed theme stays recorded so it can be repaired: creating that format then asks for an available theme instead of silently substituting another, and the settings dialog marks it unavailable.

Documents remain at `documents/<id>/index.tsx`. Grouping is separate from physical folders. Renaming projects or documents and moving documents do not move files or rewrite imports, media, comments, or PDF contents. Document IDs are unique across the workspace. Templates and themes remain shared resources. Tags are independent of projects: the library, each project, Themes, and Templates filter by the same workspace [tags](TAGS.md).

The creation service records membership before exposing a new document entry. Browser and command-line changes serialize through a local lock and atomically replace the manifest. Invalid registries are reported without being overwritten. If a process terminates while holding the project lock, the next operation recovers it only after confirming the owner is no longer running. An active or unrecognized lock remains protected; retry after the other operation finishes rather than deleting its lock blindly.

The optional `names` map is keyed by stable document ID. Without an override, the app uses the PDF metadata title. The generated `.opendoc/current.json` distinguishes the library `name` from the authored `title` and includes the active project, with its resolved `themeDefaults` for documents and presentations, alongside the document or selection. Do not edit this generated context by hand.

## Commands

Run from the workspace root, or add `--workspace <path>`. Use `npx opendoc --help` for the command list and `--json` for machine-readable output.

```sh
npx opendoc projects list
npx opendoc projects create client-work --name "Client work" --theme neutral
npx opendoc projects update client-work --name "Client publications" --theme civic-spectrum
npx opendoc projects update client-work --theme none
npx opendoc projects create studio --name "Studio" --document-theme civic-spectrum --presentation-theme field-manual
npx opendoc create proposal --project client-work --title "A proposal"
npx opendoc create kickoff --project studio --title "Kickoff" --format presentation
npx opendoc create brief --project client-work --title "A technical brief" --theme field-manual
npx opendoc projects assign proposal client-work
npx opendoc projects delete empty-project
```

`--theme` sets the default for both formats; `--document-theme` and `--presentation-theme` set one each, and `none` clears a default. An omitted flag leaves that default unchanged. `projects list --json`, `create`, and `update` report each project's resolved `themeDefaults` as `{ "document": …, "presentation": … }`, so readers need not apply the fallback themselves.

Rename, duplicate, delete, and restore documents with the `documents` command, in either edition:

```sh
npx opendoc documents rename proposal "Proposal for Acme"
npx opendoc documents duplicate proposal --id proposal-2027 --title "Proposal 2027" --project client-work
npx opendoc documents delete proposal
npx opendoc documents trash
npx opendoc documents search "quarterly budget"
npx opendoc documents restore <restore-id>
```

`documents search` looks for the words inside every document and presentation the way the app's search does (see [Search](#search)); it renders each one, so it takes longer than the others, and `--project` limits it.

The others use the same operations as the **…** menu. `rename` changes the library name only. `duplicate` copies the saved source, data, media, comments, and tags into a new document with its own history and no status; without options, the copy is `<id>-copy` named “Copy of …” in the original's project. `delete` moves the document, with its history and comments, to Trash, keeps its tags and status with it, and prints the `documents restore` command. `documents trash` lists deleted documents with their restore IDs, most recent first. `restore` also accepts a document ID when Trash holds one copy of it. It returns the document to its project under its ID; `--project <project-id|none>` chooses another project, which is needed when the original has been deleted, and `--new-id` lets it take a free ID when another document now uses its own. Never move folders in or out of `.opendoc/trash/` by hand.

A missing or unknown project prevents creation before any document folder is written. Use the normal creation command for bespoke documents too, then replace its editable source. If importing existing document folders, assign each one using the project command. Preserve unrelated assignments and stable document IDs.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { projectDefaultTheme, type Project } from '../shared/projects';
import { textLang } from '../shared/language';
import { TITLE_MAX_LENGTH } from '../shared/starters';
import type { HandSupport } from '../shared/templates';
import type { ThemeSummary } from '../shared/themes';
import { themeChoiceLabel, type ThemeFoldersManifest } from '../shared/theme-folders';
import { api, ApiError, failureMessage } from './api';
import { rememberedProject, rememberProject, type CreatePreset } from './CreateDocumentDialog';
import { handDocumentId } from './fillIn';
import { Button, Dialog, Input, SelectControl } from './ui';
import { Icon } from './ui/Icon';
import './fill-in.css';

const projectDefault = '__project_default__';
export const dataNote = 'You can change the wording, but not add or remove rows. Amounts, totals and other calculated text stay as they are: ask your agent to change them.';
export const picturesNote = 'Its picture places stay empty: only your agent can put pictures in.';

/** A template, and what the entry point already knows about where the new document goes. */
export type FillPreset = CreatePreset & { template: NonNullable<CreatePreset['template']>; hand: HandSupport };

/**
 * "Fill it in yourself": the three things a template document needs, without an agent. The service makes the document; the
 * reader opens it ready for its text to be replaced.
 */
export function FillTemplateDialog({ preset, onClose, finalFocus, projects, themes, themeFolders, documentIds, connected, onProjectCreated, onCreated }: {
  preset: FillPreset | null;
  onClose: () => void;
  finalFocus?: () => HTMLElement | boolean;
  projects: Project[];
  themes: ThemeSummary[];
  themeFolders?: ThemeFoldersManifest;
  /** IDs in use, for names an ID cannot carry. */
  documentIds: readonly string[];
  connected: boolean;
  onProjectCreated: (project: Project) => void;
  /** Resolves once the library knows the new document; the dialog stays up until then. */
  onCreated: (id: string) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [projectId, setProjectId] = useState('');
  const [projectName, setProjectName] = useState('');
  const [themeId, setThemeId] = useState(projectDefault);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [nameError, setNameError] = useState(false);
  const working = useRef(false);
  const nameField = useRef<HTMLInputElement>(null);
  // Kept while the dialog closes, so its words do not change on the way out.
  const shown = useRef(preset);
  if (preset) shown.current = preset;
  useEffect(() => {
    if (!preset) return;
    setName(''); setProjectName(''); setError(''); setNameError(false);
    setProjectId(preset.projectId || rememberedProject(projects));
    setThemeId(preset.themeId ?? projectDefault);
  }, [preset]);
  if (!shown.current) return null;
  const { template, hand } = shown.current;
  const noun = template.format;
  const project = projects.find(item => item.id === projectId);
  // With no project at all, one is named here and made first.
  const needsProject = !projects.length;
  const defaultId = project ? projectDefaultTheme(project, noun) : null;
  const defaultTheme = defaultId ? themes.find(item => item.id === defaultId && !item.error) : undefined;
  const missingDefault = Boolean(defaultId && themes.length && !defaultTheme);
  const explicit = themeId === projectDefault ? undefined : themes.find(item => item.id === themeId && !item.error);
  const theme = explicit ?? defaultTheme;
  const leftToRight = textLang(name) === 'ar' && (!theme || !theme.language || theme.language === 'english');
  const ready = connected && !busy && Boolean(name.trim()) && (needsProject ? Boolean(projectName.trim()) : Boolean(project)) && !(missingDefault && !explicit);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!ready || working.current) return;
    working.current = true; setBusy(true); setError(''); setNameError(false);
    try {
      let into = project?.id;
      if (!into) {
        const made = await api<Project>('/api/projects', { method: 'POST', body: JSON.stringify({ name: projectName.trim() }) });
        onProjectCreated(made); setProjectId(made.id); into = made.id;
      }
      const taken = new Set(documentIds);
      let created: { id: string } | undefined;
      // An ID this window picked can turn out to be in use (an unlisted folder, or another window); take the next one.
      for (let attempt = 0; !created; attempt++) {
        const id = handDocumentId(name, taken);
        try {
          created = await api<{ id: string }>(`/api/templates/${template.id}/documents`, {
            method: 'POST', body: JSON.stringify({ title: name.trim(), projectId: into, ...(explicit ? { theme: explicit.id } : {}), ...(id ? { id } : {}) }),
          });
        } catch (failure) {
          if (!id || attempt >= 20 || !(failure instanceof ApiError) || failure.status !== 409 || !failure.message.includes('already exists')) throw failure;
          taken.add(id);
        }
      }
      rememberProject(into);
      await onCreated(created.id);
      onClose();
    } catch (failure) {
      const inUse = failure instanceof ApiError && failure.status === 409 && failure.message.includes('already exists');
      setError(inUse ? `You already have a ${noun} with that name. Choose a different name.` : failureMessage(failure, 'Try again once it reconnects.'));
      if (inUse) { setNameError(true); nameField.current?.select(); }
    } finally { working.current = false; setBusy(false); }
  }

  const themeItems = [
    { value: projectDefault, label: defaultTheme ? `Project default: ${themeChoiceLabel(defaultTheme, themeFolders)}` : missingDefault ? 'Choose a theme' : 'Neutral' },
    ...themes.filter(item => !item.error).map(item => ({ value: item.id, label: themeChoiceLabel(item, themeFolders) })),
  ];
  return <Dialog.Root open={Boolean(preset)} onOpenChange={open => { if (!open && !working.current) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Backdrop className="ui-dialog-backdrop" />
      <Dialog.Popup className="help-dialog create-dialog fill-dialog" initialFocus={nameField} finalFocus={finalFocus}>
        <Dialog.Close render={<Button className="icon-button modal-close" aria-label="Close" disabled={busy} />}><Icon name="close" /></Dialog.Close>
        <Dialog.Title>Fill it in yourself</Dialog.Title>
        <Dialog.Description>A new {noun} from <bdi dir="auto" lang={textLang(template.name)}>{template.name}</bdi>. You then replace its text on the page.</Dialog.Description>
        {hand.data && <p className="fill-data-note">{dataNote}</p>}
        {hand.picturePlaces && <p className="fill-data-note">{picturesNote}</p>}
        <form onSubmit={event => void create(event)} aria-busy={busy}>
          <div className="create-field"><label htmlFor="fill-name">Name</label>
            <Input ref={nameField} id="fill-name" aria-describedby={leftToRight ? 'fill-name-note' : undefined} value={name} required maxLength={TITLE_MAX_LENGTH} autoComplete="off" readOnly={busy} aria-invalid={nameError || undefined}
              onChange={event => { setName(event.target.value); setError(''); setNameError(false); }} />
            {leftToRight && <p className="field-hint" id="fill-name-note">The layout stays left to right. For right to left, ask your agent.</p>}
          </div>
          {needsProject
            ? <div className="create-field"><label htmlFor="fill-project">Project name</label>
              <Input id="fill-project" aria-describedby="fill-project-note" value={projectName} required maxLength={120} autoComplete="off" readOnly={busy} placeholder="For example, Studio work" onChange={event => { setProjectName(event.target.value); setError(''); }} />
              <p className="field-hint" id="fill-project-note">Every {noun} belongs to a project. This one is created with it.</p>
            </div>
            : <div className="create-field"><span aria-hidden="true">Project</span><div className="purpose-select" inert={busy || undefined}>
              <SelectControl label="Project" value={projectId} onValueChange={next => { setProjectId(next); setError(''); }}
                items={[...(project ? [] : [{ value: '', label: 'Choose a project' }]), ...projects.map(item => ({ value: item.id, label: item.name }))]} />
            </div></div>}
          <div className="create-field"><span aria-hidden="true">Theme</span><div className="purpose-select" inert={busy || undefined}>
            <SelectControl label="Theme" value={themeItems.some(item => item.value === themeId) ? themeId : projectDefault} onValueChange={next => { setThemeId(next); setError(''); }} items={themeItems} />
          </div>
            {missingDefault && !explicit && <p className="field-hint">The project’s default {noun} theme, {defaultId}, is not available. Choose a theme.</p>}
          </div>
          {error && <p className="field-error" role="alert">{error}</p>}
          {!connected && <p className="field-error" role="status">Connection lost. You can create it when OpenDoc is back.</p>}
          <div className="dialog-actions"><Dialog.Close render={<Button disabled={busy} />}>Cancel</Dialog.Close><Button className="primary" type="submit" focusableWhenDisabled disabled={!ready}>{busy ? 'Creating…' : 'Create and fill in'}</Button></div>
        </form>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}

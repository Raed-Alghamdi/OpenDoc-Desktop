// The right click menu of a text field and of selected words. Electron shows none of its own. No Electron import.

/**
 * @param params Electron's `context-menu` parameters
 * @returns the menu's template, empty where there is nothing to do with the clipboard
 */
export function contextTemplate({ isEditable, selectionText, editFlags = {} }) {
  if (isEditable) {
    return [
      { role: 'cut', enabled: Boolean(editFlags.canCut) },
      { role: 'copy', enabled: Boolean(editFlags.canCopy) },
      { role: 'paste', enabled: Boolean(editFlags.canPaste) },
      { type: 'separator' },
      { role: 'selectAll', enabled: Boolean(editFlags.canSelectAll) },
    ];
  }
  return selectionText?.trim() ? [{ role: 'copy', enabled: editFlags.canCopy !== false }] : [];
}

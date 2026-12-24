// One choice of light or dark for the whole app: `appearance` in config.json ('system', 'light' or 'dark'; absent means
// system, and that nobody chose yet). It becomes nativeTheme.themeSource, so every window follows, prefers-color-scheme
// inside pages included, and so does what Chromium or macOS draws (Linux's GTK dialogs keep the desktop's theme). The
// workspace page hears and tells it through the preload script.
export const appearanceValues = ['system', 'light', 'dark'];
export const isAppearance = value => appearanceValues.includes(value);

/** --background of src/app/colors.css: what a window shows before its page has painted, so dark never starts white. */
export const backgrounds = { light: '#f8f8f8', dark: '#181818', darkContrast: '#000000' };
export const backgroundFor = theme => !theme.shouldUseDarkColors ? backgrounds.light : theme.shouldUseHighContrastColors ? backgrounds.darkContrast : backgrounds.dark;

/** @param theme Electron's nativeTheme. */
export function createAppearance({ config, theme, log = message => console.error(message) }) {
  let chosen; // undefined until somebody chose
  const apply = () => { theme.themeSource = chosen ?? 'system'; };

  const appearance = {
    get value() { return chosen ?? 'system'; },
    /** Read the saved choice. Call before the first window. */
    async load() {
      try {
        const saved = (await config.read()).appearance;
        if (isAppearance(saved)) chosen = saved;
      } catch (error) { log(`Could not read the appearance: ${error.message}`); }
      apply();
    },
    /** Takes effect at once; resolves when it is saved. False for a value that is not one of the three. */
    async set(value) {
      if (!isAppearance(value)) return false;
      chosen = value;
      apply();
      try { await config.update({ appearance: value }); } catch (error) { log(`Could not save the appearance: ${error.message}`); }
      return true;
    },
    /**
     * The choice made in the Settings window: saved first, then applied. It throws when it cannot be saved, and then
     * nothing has changed. False for a value that is not one of the three.
     */
    async choose(value) {
      if (!isAppearance(value)) return false;
      await config.update({ appearance: value });
      chosen = value;
      apply();
      return true;
    },
    /**
     * A workspace page starting, with the choice its own storage holds (null when it never had one). Returns the value the
     * page must store before it paints, or null to leave its storage alone. While nobody has chosen for the app, the page's
     * stored choice becomes the app's: people who already chose dark keep it.
     */
    pageStarts(stored) {
      if (chosen === undefined && isAppearance(stored)) void appearance.set(stored);
      return chosen ?? null;
    },
  };
  return appearance;
}

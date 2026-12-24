// Names, paths and messages the user or a document wrote, shown the way the workspace page shows them. Loaded before a
// page's own script. Each text is isolated in a <bdi>: it reads in its own direction and the line around it keeps its own.

/** Text that may be Arabic, English or both: it takes its own direction, and is marked Arabic when mostly Arabic. */
function isolate(text) {
  const node = document.createElement('bdi');
  node.dir = 'auto';
  node.textContent = text;
  const arabic = (text.match(/\p{Script=Arabic}/gu) ?? []).length;
  if (arabic && arabic >= (text.match(/\p{Script=Latin}/gu) ?? []).length) node.lang = 'ar';
  return node;
}

function userText(node, text) {
  node.replaceChildren(isolate(text));
  return node;
}

/**
 * A folder or file name. One that starts in English keeps each Arabic run to itself, or the numbers after it would move
 * to the wrong side: in "upgrade-اسم-2026" the date stays at the end. A run takes its vowel marks and stretched letters
 * (not Arabic script to Unicode, but cutting at one would break the word apart) and the words joined to it.
 */
const arabicWord = String.raw`\p{Script=Arabic}[\p{Script=Arabic}\p{M}\u0640\u200C\u200D]*`;
const arabicRun = new RegExp(`(${arabicWord}(?:[ _.-]+${arabicWord})*)`, 'u');

function fileName(text) {
  const name = isolate(text);
  if (/^[^\p{L}]*\p{Script=Latin}/u.test(text)) name.replaceChildren(...text.split(arabicRun).map((part, index) => index % 2 ? isolate(part) : part));
  return name;
}

/** A path reads left to right. Each folder name is kept to itself, so Arabic names do not swap places around the slashes. */
function pathText(node, path, after = '') {
  node.dir = 'ltr';
  node.replaceChildren(...path.split(/([\\/])/).filter(Boolean).map(part => part === '/' || part === '\\' ? part : fileName(part)), after);
  return node;
}

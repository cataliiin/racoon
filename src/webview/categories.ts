import type { CategoriesState, CategoryView, FromCategories, ToCategories } from '../shared/protocol.ts';
import { button, h, swap, textarea } from './common/dom.ts';

declare function acquireVsCodeApi(): { postMessage(message: FromCategories): void };

const vscode = acquireVsCodeApi();
const post = (message: FromCategories): void => vscode.postMessage(message);
const app = document.getElementById('app')!;

const OTHER = 'other';
const SAVE_DELAY = 250;

let state: CategoriesState | null = null;
let chosen = '';
/** The name being given to a new category; null when none is made. */
let naming: string | null = null;
/** Rules typed here that the state does not have yet. */
const typed = new Map<string, { rules: string; change: number }>();
let changes = 0;
let saving: { id: string; timer: number } | null = null;

function plural(count: number, one: string): string {
  return `${count} ${count === 1 ? one : `${one}s`}`;
}

function rulesOf({ id, rules }: CategoryView): string {
  return typed.get(id)?.rules ?? rules;
}

function save(): void {
  if (!saving) return;
  clearTimeout(saving.timer);
  const { id } = saving;
  saving = null;
  const text = typed.get(id);
  if (text) post({ type: 'rules', id, ...text });
}

function type(id: string, rules: string): void {
  if (saving?.id !== id) save();
  if (saving) clearTimeout(saving.timer);
  typed.set(id, { rules, change: ++changes });
  saving = { id, timer: window.setTimeout(save, SAVE_DELAY) };
}

function choose(id: string): void {
  save();
  chosen = id;
  naming = null;
  render();
}

function isTaken(name: string, id?: string): boolean {
  const same = (other: string) => other.toLowerCase() === name.trim().replace(/\s+/g, ' ').toLowerCase();
  return same('Other') || state!.categories.some((category) => category.id !== id && same(category.name));
}

/** Tells at once when the name cannot be used. */
function nameField(key: string, value: string, id: string | undefined, onInput: (value: string) => void): HTMLInputElement {
  const field = h('input', { key, attributes: { type: 'text', 'aria-label': 'Name', maxlength: '40' } });
  field.value = value;
  field.spellcheck = false;
  field.addEventListener('input', () => {
    const taken = isTaken(field.value, id);
    field.setAttribute('aria-invalid', String(taken));
    field.title = taken ? 'There is a category with this name.' : '';
    onInput(field.value);
  });
  return field;
}

// --- The categories, on the left ---

function row(current: CategoriesState, { id, name }: { id: string; name: string }, index: number): HTMLElement {
  const count = current.files.filter(({ lines }) => id in lines).length;
  const isChosen = naming === null && id === chosen;
  const open = h('button', {
    class: 'name', key: `kind:${id}`, onClick: () => choose(id),
    attributes: { type: 'button', ...(isChosen && { 'aria-current': 'true' }) },
  }, h('span', {}, name), h('span', { class: 'number-of', title: `${plural(count, 'file')} in this review` }, String(count)));
  const move = (by: 1 | -1) => {
    const label = by === 1 ? 'Move down' : 'Move up';
    const item = button('', () => post({ type: 'move', id, by }), {
      key: `move:${by}:${id}`, class: `move chevron${by === 1 ? ' down' : ''}`, title: label,
      disabled: by === 1 ? index === current.categories.length - 1 : index === 0,
    });
    item.setAttribute('aria-label', label);
    return item;
  };
  return h('div', { class: `kind${isChosen ? ' chosen' : ''}` }, open, id !== OTHER && move(-1), id !== OTHER && move(1));
}

function newCategory(): HTMLElement {
  if (naming === null) {
    return button('New category', () => {
      save();
      naming = '';
      render();
      app.querySelector<HTMLElement>('[data-key="new-name"]')?.focus();
    }, { key: 'new', class: 'link' });
  }
  const field = nameField('new-name', naming, undefined, (value) => (naming = value));
  field.placeholder = 'Name, then Enter';
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      naming = null;
      render();
      app.querySelector<HTMLElement>('[data-key="new"]')?.focus();
    } else if (event.key === 'Enter' && !event.isComposing && field.value.trim() !== '' && !isTaken(field.value)) {
      naming = null;
      post({ type: 'create', name: field.value });
    }
  });
  return field;
}

function list(current: CategoriesState): HTMLElement {
  return h('nav', { attributes: { 'aria-label': 'Categories' } },
    ...current.categories.map((category, index) => row(current, category, index)),
    row(current, { id: OTHER, name: 'Other' }, -1),
    h('hr'),
    newCategory(),
    current.missing.length > 0 && button(`Bring back ${current.missing.join(', ')}`, () => post({ type: 'restoreDefaults' }), {
      key: 'restore', class: 'link', title: 'Built-in categories that were deleted',
    }));
}

// --- The chosen one, on the right ---

/** Puts the cursor on the rule that caught a file. */
function showRule(line: number): void {
  const area = app.querySelector<HTMLTextAreaElement>('[data-key^="rules:"]');
  if (!area) return;
  const lines = area.value.split('\n');
  const start = lines.slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0);
  area.focus();
  area.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
  const height = Number.parseFloat(getComputedStyle(area).lineHeight);
  area.scrollTop = Math.max(0, (line - 1) * height - area.clientHeight / 2);
}

function caught(current: CategoriesState, category: CategoryView | null): HTMLElement {
  const id = category?.id ?? OTHER;
  // The numbers of the lines are about the rules as they were saved.
  const lines = category?.rules.split(/\r?\n/) ?? [];
  const files = current.files.filter((file) => id in file.lines);
  const rows = files.map((file) => {
    const line = file.lines[id]!;
    return h('li', {},
      h('button', { class: 'file', key: `file:${file.path}`, title: `${file.path}\nOpen in the panel`, attributes: { type: 'button' }, onClick: () => post({ type: 'open', path: file.path }) },
        // The end of a long path says more; the marks keep its slashes in place.
        h('span', {}, `\u200e${file.path}\u200e`)),
      category && h('button', { class: 'rule', key: `rule:${file.path}`, title: 'Show the rule', attributes: { type: 'button' }, onClick: () => showRule(line) }, lines[line - 1]?.trim() ?? ''));
  });
  const none = current.files.length === 0 ? 'There are no changes to review now.'
    : category ? 'No file in this review matches.' : 'Every file in this review is in a category.';
  return h('div', { class: 'side' },
    h('div', {}, h('h2', {}, 'Files in this review'), h('p', { class: 'quiet' }, `${files.length} of ${current.files.length}`)),
    h('ul', { class: 'caught scroll', key: `caught:${id}` }, ...(rows.length > 0 ? rows : [h('li', { class: 'none quiet' }, none)])));
}

function editor(current: CategoriesState): HTMLElement {
  const category = current.categories.find(({ id }) => id === chosen);
  if (!category) {
    return h('div', { class: 'editor' },
      h('p', { class: 'quiet' }, 'What no category catches ends up here. It has no rules of its own.'),
      h('div', { class: 'sides one' }, caught(current, null)));
  }
  const { id } = category;
  const rules = textarea(`rules:${id}`, `Rules of ${category.name}`, rulesOf(category), (value) => type(id, value));
  rules.addEventListener('blur', save);
  return h('div', { class: 'editor' }, about(category),
    h('div', { class: 'sides' },
      h('div', { class: 'side' },
        h('div', {}, h('h2', {}, 'Rules'), h('p', { class: 'quiet' }, 'Like .gitignore, but what matches is in. Saved as you type.')), rules),
      caught(current, category)));
}

/** The name and what can be done with the category. */
function about(category: CategoryView): HTMLElement {
  const { id } = category;
  const name = nameField(`name:${id}`, category.name, id, () => {});
  name.addEventListener('change', () => {
    if (name.value.trim() === '' || isTaken(name.value, id)) name.value = category.name;
    else post({ type: 'rename', id, name: name.value });
    name.removeAttribute('aria-invalid');
  });
  name.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') name.value = category.name;
    if (event.key === 'Escape' || (event.key === 'Enter' && !event.isComposing)) name.blur();
  });
  return h('div', { class: 'about' }, name,
    category.canReset && button('Reset to default', () => { save(); post({ type: 'reset', id }); }, {
      key: 'reset', class: 'tool', title: 'Goes back to the rules that came with Racoon',
    }),
    button('Open as file', () => { save(); post({ type: 'openFile', id }); }, { key: 'as-file', class: 'tool', title: 'Opens the rules in an editor tab' }),
    button('Delete', () => { save(); post({ type: 'delete', id }); }, { key: 'delete', class: 'tool', title: 'Deletes the category. No project file is touched.' }));
}

/** Everything around the rules. The box they are typed in stays, or Ctrl+Z would forget what was typed. */
function refresh(current: CategoriesState, category: CategoryView, rules: HTMLTextAreaElement): void {
  const focused = document.activeElement;
  const key = focused instanceof HTMLElement ? focused.dataset['key'] : undefined;
  const range = focused instanceof HTMLInputElement ? [focused.selectionStart, focused.selectionEnd] as const : null;
  const scroll = app.querySelector('.caught')!.scrollTop;
  app.querySelector('nav')!.replaceWith(list(current));
  // A name half typed stays as it is.
  if (key !== `name:${category.id}`) app.querySelector('.about')!.replaceWith(about(category));
  app.querySelector('.side:last-child')!.replaceWith(caught(current, category));
  app.querySelector('.caught')!.scrollTop = scroll;
  if (rules.value !== rulesOf(category)) rules.value = rulesOf(category);
  if (!key || document.activeElement === focused) return;
  const target = app.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
  target?.focus({ preventScroll: true });
  // An arrow that got to the end of its way cannot hold the focus.
  if (document.activeElement !== target) app.querySelector<HTMLElement>(`[data-key="kind:${CSS.escape(category.id)}"]`)?.focus({ preventScroll: true });
  if (range && target instanceof HTMLInputElement) target.setSelectionRange(...range);
}

function render(): void {
  if (!state) return;
  const current = state;
  if (chosen !== OTHER && !current.categories.some(({ id }) => id === chosen)) chosen = current.categories[0]?.id ?? OTHER;
  const category = current.categories.find(({ id }) => id === chosen);
  const rules = category && app.querySelector<HTMLTextAreaElement>(`[data-key="rules:${category.id}"]`);
  if (rules) {
    refresh(current, category, rules);
    return;
  }
  swap(app,
    h('header', {}, h('div', { class: 'row' },
      h('div', { class: 'titles' },
        h('h1', {}, 'Categories'),
        h('p', { class: 'quiet' }, 'Kinds of files to filter a review by. The same in all your projects; a file can be in several.')))),
    h('main', { class: 'kinds' }, list(current), editor(current)));
}

window.addEventListener('message', ({ data }: MessageEvent<ToCategories>) => {
  if (data.type === 'show') {
    if (data.id !== null) choose(data.id);
    return;
  }
  for (const [id, { change }] of typed) if (change <= data.state.seen) typed.delete(id);
  if (JSON.stringify({ ...data.state, seen: 0 }) === JSON.stringify({ ...state, seen: 0 })) return;
  ({ state } = data);
  render();
});

post({ type: 'ready' });

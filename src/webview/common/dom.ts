type Child = Node | string | null | false | undefined;

interface Props {
  class?: string;
  title?: string;
  /** Identifies the element across renders, to give the focus back. */
  key?: string;
  attributes?: Record<string, string>;
  onClick?: () => void;
}

/** Builds an element. Strings always become text, never markup. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (props.class) element.className = props.class;
  if (props.title) element.title = props.title;
  if (props.key) element.dataset['key'] = props.key;
  for (const [name, value] of Object.entries(props.attributes ?? {})) element.setAttribute(name, value);
  if (props.onClick) element.addEventListener('click', props.onClick);
  for (const child of children) {
    if (child !== null && child !== undefined && child !== false) element.append(child);
  }
  return element;
}

export function button(
  label: string,
  onClick: () => void,
  options: {
    key: string; class?: string; shortcut?: string | undefined; title?: string; disabled?: boolean;
    /** For a button that stays on. */
    pressed?: boolean;
  },
): HTMLButtonElement {
  const element = h(
    'button',
    {
      class: options.class ?? 'secondary',
      key: options.key,
      onClick,
      attributes: { type: 'button' },
      ...(options.title && { title: options.title }),
    },
    label,
    options.shortcut && h('kbd', { attributes: { 'aria-hidden': 'true' } }, options.shortcut),
  );
  if (options.shortcut) element.setAttribute('aria-keyshortcuts', options.shortcut);
  if (options.pressed !== undefined) element.setAttribute('aria-pressed', String(options.pressed));
  element.disabled = options.disabled ?? false;
  return element;
}

export function textarea(
  key: string,
  label: string,
  value: string,
  onInput: (value: string) => void,
  className = '',
): HTMLTextAreaElement {
  const element = h('textarea', { key, class: className, attributes: { 'aria-label': label, rows: '2' } });
  element.value = value;
  element.spellcheck = false;
  element.addEventListener('input', () => onInput(element.value));
  return element;
}

/**
 * Like `scrollIntoView`, which also moves the frame VS Code keeps the page in,
 * and cuts a few pixels off the bar at the top for good.
 */
export function bringToTop(element: HTMLElement): void {
  const margin = Number.parseFloat(getComputedStyle(element).scrollMarginTop) || 0;
  window.scrollBy(0, element.getBoundingClientRect().top - margin);
}

/** Moves the page only as much as it takes to see the element between the two bars. */
export function bringIntoView(element: HTMLElement): void {
  const { top, bottom } = element.getBoundingClientRect();
  // The bar of a block stays over its code.
  const over = element.parentElement?.closest('.file-part')?.querySelector<HTMLElement>(':scope > .part-bar')?.offsetHeight ?? 0;
  const first = (document.querySelector('header')?.getBoundingClientRect().bottom ?? 0) + 8 + over;
  // A bar that belongs to what is being shown stays over the page too.
  const bar = element.closest('.block')?.querySelector<HTMLElement>(':scope > .sticky');
  const under = bar && !bar.contains(element) ? bar.offsetHeight : 0;
  const last = (document.querySelector('footer')?.getBoundingClientRect().top ?? window.innerHeight) - 8 - under;
  if (top < first || bottom - top > last - first) window.scrollBy(0, top - first);
  else if (bottom > last) window.scrollBy(0, bottom - last);
}

export function focusKey(key: string): boolean {
  const target = document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
  target?.focus({ preventScroll: true });
  if (target) bringIntoView(target);
  return target !== null;
}

/** Replaces the page and puts the focus, the selection and the inner scrolls back. */
export function swap(app: HTMLElement, ...children: HTMLElement[]): void {
  const focused = document.activeElement as HTMLElement | null;
  const key = focused?.dataset?.['key'];
  const selection =
    focused instanceof HTMLTextAreaElement ? [focused.selectionStart, focused.selectionEnd] as const : null;
  const scrolling = '.diff, .scroll, textarea';
  const scrolls = new Map(
    [...app.querySelectorAll<HTMLElement>(scrolling)].map((item) => [item.dataset['key'], [item.scrollLeft, item.scrollTop] as const]),
  );
  const opened = new Set([...app.querySelectorAll<HTMLElement>('details[data-key][open]')].map((item) => item.dataset['key']));
  app.replaceChildren(...children);
  // First, for their height counts in the scrolls.
  for (const item of app.querySelectorAll<HTMLDetailsElement>('details[data-key]')) item.open = opened.has(item.dataset['key']);
  for (const item of app.querySelectorAll<HTMLElement>(scrolling)) {
    const [left, top] = scrolls.get(item.dataset['key']) ?? [0, 0];
    item.scrollLeft = left;
    item.scrollTop = top;
  }
  if (!key) return;
  const target = app.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
  target?.focus({ preventScroll: true });
  if (selection && target instanceof HTMLTextAreaElement) target.setSelectionRange(...selection);
}

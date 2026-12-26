import type { FromRaccoon, RaccoonMood, RaccoonPace, RaccoonRest, RaccoonStep, ToRaccoon } from '../shared/protocol.ts';
import { button, h } from './common/dom.ts';
import { giveUp, raccoon } from './raccoonDrawing.ts';

declare function acquireVsCodeApi(): { postMessage(message: FromRaccoon): void };

const vscode = acquireVsCodeApi();
/** How long the steps take together, and then what was found. What the user does often is told quickly. */
const PACES: Record<RaccoonPace, { readonly search: number; readonly found: number }> = {
  full: { search: 2550, found: 1100 },
  quick: { search: 1400, found: 1000 },
  news: { search: 0, found: 1300 },
};
/** A quick look that found nothing has nothing to tell either. */
const NOTHING = { search: 700, found: 850 };
const STEPS = 4;
/** The raccoon goes into the bin; as long as its animation. */
const DIVE = 600;
const READ = 1500;
/** A file or function name stays at least this long. */
const FLICKER = 90;

interface Scene {
  readonly mood: RaccoonMood;
  text: string;
  /** Shown one after the other. */
  details: readonly string[];
  lasts: number;
  /** Said with a check mark once it is over. */
  done?: string;
}

const app = document.getElementById('app')!;
const text = h('div', { class: 'den-text' });
const detail = h('div', { class: 'den-detail quiet' });
const dones = h('div', { class: 'den-dones quiet' });
const more = h('div', { class: 'den-more' });
const hint = h('div', { class: 'den-hint quiet' }, 'Click to skip');
const den = h('div', { class: 'den' }, text, detail, dones, more, hint);
app.append(den);

let rest: RaccoonRest | null = null;
let mood: RaccoonMood | null = null;
let scene: Scene | null = null;
/** The steps of this show, to know them when more is told about one. */
const steps = new Map<RaccoonStep['kind'], Scene>();
let queue: Scene[] = [];
/** The work is not over: its last step stays until there is another. */
let working = false;
let leaving = false;
let hurried = false;
let timer = 0;
let pace: RaccoonPace = 'full';
let began = 0;
let flicker = 0;

function isStill(): boolean {
  return document.body.classList.contains('vscode-reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function draw(next: RaccoonMood): void {
  // Drawn again, it would start its move from the beginning.
  if (next === mood) return;
  const drawn = den.querySelector('.rc');
  if (next === 'nothing' && drawn && mood === 'search') giveUp(drawn);
  else {
    drawn?.remove();
    den.prepend(raccoon(next === 'nothing' ? 'search' : next));
    if (next === 'nothing') giveUp(den.querySelector('.rc')!);
  }
  mood = next;
}

function tell(words: string, details: readonly string[], lasts: number): void {
  text.textContent = words;
  clearInterval(flicker);
  detail.textContent = details[0] ?? '';
  const shown = isStill() ? 1 : Math.min(details.length, Math.floor(lasts / FLICKER));
  if (shown < 2) return;
  let index = 0;
  flicker = window.setInterval(() => {
    index += 1;
    if (index >= shown) return clearInterval(flicker);
    detail.textContent = details[Math.floor((index * details.length) / shown)]!;
  }, lasts / shown);
}

function play(): void {
  clearTimeout(timer);
  timer = 0;
  if (queue.length === 0 && working) return;
  if (scene?.done) dones.append(h('div', {}, `✓ ${scene.done}`));
  scene = queue.shift() ?? null;
  hint.hidden = !scene;
  if (scene) {
    // What was found takes the place of how it was looked for.
    if (scene.mood !== 'search') dones.replaceChildren();
    more.hidden = true;
    draw(scene.mood);
    tell(scene.text, scene.details, scene.lasts);
    timer = window.setTimeout(play, scene.lasts);
    return;
  }
  dones.replaceChildren();
  if (leaving) vscode.postMessage({ type: 'left' });
  else if (rest) {
    draw('sleep');
    tell(rest.text, [], 0);
    more.hidden = false;
  }
}

function addStep({ kind, ...step }: RaccoonStep): void {
  const known = steps.get(kind);
  if (known) {
    Object.assign(known, step);
    // Being told right now: the names come as soon as they are known.
    if (known === scene && step.details.length > 0) tell(step.text, step.details, known.lasts / 2);
    return;
  }
  const added: Scene = { mood: 'search', lasts: PACES[pace].search / STEPS, ...step };
  steps.set(kind, added);
  queue.push(added);
  if (timer === 0) play();
}

/** The work is over: its steps share the time that is left for them. */
function finish(search: number, scenes: Scene[]): void {
  const wasWorking = working;
  working = false;
  if (hurried) {
    queue = [];
    return play();
  }
  if (wasWorking && scene) {
    const share = Math.max(0, search - (Date.now() - began)) / (queue.length + 1);
    for (const step of queue) step.lasts = share;
    clearTimeout(timer);
    timer = window.setTimeout(play, share);
  }
  queue.push(...scenes);
  if (timer === 0) play();
}

window.addEventListener('message', ({ data }: MessageEvent<ToRaccoon>) => {
  switch (data.type) {
    case 'start':
      steps.clear();
      queue = [];
      dones.replaceChildren();
      [working, leaving, hurried, scene] = [true, false, false, null];
      clearTimeout(timer);
      timer = 0;
      ({ pace } = data);
      began = Date.now();
      return;
    case 'step': return addStep(data.step);
    case 'leave': {
      leaving = true;
      const { search, found } = !data.found && pace === 'quick' ? NOTHING : PACES[pace];
      return finish(search, [
        { mood: data.found ? 'found' : 'nothing', text: data.text, details: [data.detail], lasts: found },
        ...(isStill() ? [] : [{ mood: 'leave' as const, text: data.text, details: [data.detail], lasts: DIVE }]),
      ]);
    }
    case 'rest': {
      ({ rest } = data);
      const { action } = rest;
      more.replaceChildren(h('p', { class: 'quiet' }, rest.detail),
        ...(action ? [button(action, () => vscode.postMessage({ type: 'pickScope' }), { key: 'scope', class: 'primary' })] : []));
      // The list was emptied again before the raccoon had left.
      if (leaving) {
        leaving = false;
        queue = [];
        return play();
      }
      return finish(pace === 'quick' ? NOTHING.search : PACES[pace].search, data.news ? [{ mood: 'nothing', text: data.news, details: [], lasts: READ }] : []);
    }
  }
});

/** Nobody has to wait for the show. */
function skip(): void {
  if (!scene) return;
  hurried = true;
  queue = [];
  play();
}
document.addEventListener('click', skip);
document.addEventListener('keydown', ({ key }) => {
  if (key === 'Escape') skip();
});

vscode.postMessage({ type: 'ready' });

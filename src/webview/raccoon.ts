import type { FromRaccoon, RaccoonMood, RaccoonRest, ToRaccoon } from '../shared/protocol.ts';
import { button, h } from './common/dom.ts';
import { raccoon } from './common/raccoon.ts';

declare function acquireVsCodeApi(): { postMessage(message: FromRaccoon): void };

const vscode = acquireVsCodeApi();
/** A step stays this long, so that it can be read. */
const STEP = 450;
/** One jump with the block, then into the bin. */
const JUMP = 1000;
const DIVE = 750;
const READ = 2500;

interface Scene {
  readonly mood: RaccoonMood;
  readonly text: string;
  readonly lasts: number;
}

const app = document.getElementById('app')!;
const text = h('div', { class: 'den-text' });
const more = h('div', { class: 'den-more' });
const den = h('div', { class: 'den' }, text, more);
app.append(den);

let rest: RaccoonRest | null = null;
let mood: RaccoonMood | null = null;
let scene: Scene | null = null;
let leaving = false;
let timer = 0;
let queue: Scene[] = [];

function draw(next: RaccoonMood, words: string): void {
  text.textContent = words;
  // Drawn again, it would start its move from the beginning.
  if (next === mood) return;
  mood = next;
  den.querySelector('.rc')?.remove();
  den.prepend(raccoon(next));
}

function play(): void {
  scene = queue.shift() ?? null;
  if (scene) {
    draw(scene.mood, scene.text);
    timer = window.setTimeout(play, scene.lasts);
  } else if (leaving) vscode.postMessage({ type: 'left' });
  else if (rest) draw('sleep', rest.text);
}

/** Drops what is on now and goes on with the next. */
function skip(): void {
  clearTimeout(timer);
  play();
}

function isStill(): boolean {
  return document.body.classList.contains('vscode-reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
}

window.addEventListener('message', ({ data }: MessageEvent<ToRaccoon>) => {
  const searching = scene?.mood === 'search';
  if (data.type === 'step') {
    if (!searching) queue = [];
    queue.push({ mood: 'search', text: data.text, lasts: STEP });
    more.hidden = true;
    if (!searching) skip();
    return;
  }
  leaving = data.type === 'leave';
  // The steps are told to the end; anything else gives way.
  queue = queue.filter((next) => searching && next.mood === 'search');
  if (data.type === 'leave') {
    more.hidden = true;
    if (isStill()) queue = [];
    else queue.push({ mood: 'found', text: data.text, lasts: JUMP }, { mood: 'leave', text: data.text, lasts: DIVE });
  } else {
    ({ rest } = data);
    const { action, detail } = rest;
    more.hidden = false;
    more.replaceChildren(h('p', { class: 'quiet' }, detail),
      ...(action ? [button(action, () => vscode.postMessage({ type: 'pickScope' }), { key: 'scope', class: 'primary' })] : []));
    if (data.news) queue.push({ mood: 'calm', text: data.news, lasts: READ });
  }
  if (!searching || (leaving && queue.length === 0)) skip();
});

// Nobody has to wait for the show.
document.addEventListener('click', () => {
  if (leaving) vscode.postMessage({ type: 'left' });
});

vscode.postMessage({ type: 'ready' });

import type { ArchivedFile } from '../../core/formats/archives.ts';
import { compareImages, sizeText } from '../../core/formats/images.ts';
import { lengthText, type MediaKind, mediaType } from '../../core/formats/media.ts';
import type { CodeView } from '../../shared/codeView.ts';
import type { FileView, MediaData, ToPanel } from '../../shared/protocol.ts';
import { archiveChanges, archiveListing, filesText } from './archives.ts';
import { button, h } from '../common/dom.ts';
import { compareFonts, fontSpecimen, type LoadedFont, loadFont } from './fonts.ts';

type Side = 'old' | 'new';

interface Version {
  readonly bytes: number;
  /** Null when it cannot be shown. */
  readonly element: HTMLElement | null;
  readonly controls?: HTMLElement;
  readonly font?: LoadedFont;
  readonly files?: readonly ArchivedFile[];
  /** What is wrong, or what is missing. */
  readonly problem: string;
  /** Of what is seen, in pixels; 0 for sound. */
  readonly width: number;
  readonly height: number;
  /** In seconds; 0 when it is not known. */
  readonly length: number;
}

interface Versions {
  readonly old: Version | null;
  readonly new: Version | null;
  /** Lies over the new image, where it differs from the old one. */
  readonly marks: HTMLElement | null;
  readonly summary: string | HTMLElement;
}

/** Files already loaded, the last ones used at the end; null while they are on their way. */
const loaded = new Map<string, Versions | null>();
const KEPT = 6;
/** Comparing more pixels than this would block the page. */
const MAX_PIXELS = 24_000_000;

const keyOf = (path: string, version: string) => `${path}\n${version}`;

const NAMES: Record<MediaKind, string> = { image: 'image', audio: 'sound', video: 'video', font: 'font', archive: 'archive' };

async function loadImage(image: HTMLImageElement, url: string): Promise<Partial<Version>> {
  image.src = url;
  await image.decode();
  const { naturalWidth: width, naturalHeight: height } = image;
  // An SVG may have proportions but no size of its own, and would shrink to nothing.
  if (width > 0 && height > 0) {
    image.style.width = `min(${width}px, ${(65 * width) / height}vh)`;
    image.style.aspectRatio = `${width} / ${height}`;
  }
  return { width, height };
}

function happens(element: HTMLElement, event: string, limit: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event}`)), limit);
    element.addEventListener(event, () => { clearTimeout(timer); resolve(); }, { once: true });
    element.addEventListener('error', () => { clearTimeout(timer); reject(new Error('unreadable')); }, { once: true });
  });
}

const clock = (seconds: number) => {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

/** The player's own buttons keep every key to themselves, so the shortcuts would stop working after a click. */
function controlsOf(player: HTMLMediaElement, key: string, label: string): HTMLElement {
  const length = Number.isFinite(player.duration) ? player.duration : 0;
  const toggle = () => void (player.paused ? player.play().catch(() => {}) : player.pause());
  const play = button('▶', toggle, { key, class: 'icon' });
  const time = h('span', { class: 'quiet count' });
  const position = h('input', {
    key: `${key}:position`, attributes: { type: 'range', min: '0', max: String(length), step: 'any', value: '0', 'aria-label': `Position: ${label}` },
  });
  const show = () => {
    play.textContent = player.paused ? '▶' : '❚❚';
    play.title = player.paused ? 'Play' : 'Pause';
    play.setAttribute('aria-label', `${play.title}: ${label}`);
    position.value = String(player.currentTime);
    position.setAttribute('aria-valuetext', clock(player.currentTime));
    time.textContent = length > 0 ? `${clock(player.currentTime)} / ${clock(length)}` : clock(player.currentTime);
  };
  // The player tells its time only a few times a second, which looks jerky.
  const follow = () => {
    show();
    if (!player.paused && player.isConnected) requestAnimationFrame(follow);
  };
  position.disabled = length === 0;
  position.addEventListener('input', () => (player.currentTime = Number(position.value)));
  player.addEventListener('play', follow);
  for (const event of ['pause', 'seeked', 'timeupdate', 'ended']) player.addEventListener(event, show);
  if (player instanceof HTMLVideoElement) player.addEventListener('click', toggle);
  show();
  return h('div', { class: 'player' }, play, position, time);
}

const WEBM_CODECS = { V_VP8: 'vp8', V_VP9: 'vp09.00.41.08', V_AV1: 'av01.0.08M.08', A_OPUS: 'opus', A_VORBIS: 'vorbis' };

/** VS Code comes without a reader for WebM files, but not without one for WebM streams. */
async function streamWebm(player: HTMLMediaElement, url: string): Promise<void> {
  const comma = url.indexOf(',');
  const bytes = Uint8Array.from(atob(url.slice(comma + 1)), (letter) => letter.charCodeAt(0));
  // The tracks are described at the beginning, by names that are plain text.
  const start = new TextDecoder('latin1').decode(bytes.subarray(0, 65_536));
  const codecs = Object.entries(WEBM_CODECS).filter(([name]) => start.includes(name)).map(([, codec]) => codec);
  const source = new MediaSource();
  const address = URL.createObjectURL(source);
  try {
    const opened = new Promise((resolve) => source.addEventListener('sourceopen', resolve, { once: true }));
    const ready = happens(player, 'loadedmetadata', 15_000);
    player.src = address;
    await Promise.race([opened, ready]);
    const buffer = source.addSourceBuffer(`${url.slice(5, url.indexOf(';'))}; codecs="${codecs.join(', ')}"`);
    const taken = new Promise((resolve) => buffer.addEventListener('updateend', resolve, { once: true }));
    buffer.appendBuffer(bytes);
    await Promise.all([taken, ready]);
    if (source.readyState === 'open') source.endOfStream();
  } finally {
    URL.revokeObjectURL(address);
  }
}

async function loadPlayer(player: HTMLMediaElement, url: string, aac: boolean, key: string, label: string): Promise<Partial<Version>> {
  player.preload = 'metadata';
  const ready = happens(player, 'loadedmetadata', 15_000);
  player.src = url;
  await ready.catch((error) => {
    if (!/^data:\w+\/webm;/.test(url)) throw error;
    return streamWebm(player, url);
  });
  if (player.duration === Infinity) {
    // Recordings may not say how long they are until their end is reached.
    const known = happens(player, 'durationchange', 1500).catch(() => {});
    player.currentTime = Number.MAX_SAFE_INTEGER;
    await known;
    player.currentTime = 0;
  }
  // Two at once cannot be told apart.
  player.addEventListener('play', () => {
    for (const other of document.querySelectorAll<HTMLMediaElement>('audio, video')) if (other !== player) other.pause();
  });
  const isVideo = player instanceof HTMLVideoElement;
  const [width, height] = isVideo ? [player.videoWidth, player.videoHeight] : [0, 0];
  return {
    controls: controlsOf(player, key, label), width, height, length: Number.isFinite(player.duration) ? player.duration : 0,
    problem: isVideo && width === 0 ? 'VS Code can play only the sound of this video.'
      : aac && player.canPlayType('audio/mp4; codecs="mp4a.40.2"') === '' ? 'This video has sound, but VS Code cannot play it.' : '',
  };
}

async function load(data: MediaData | null, kind: MediaKind, key: string, label: string): Promise<Version | null> {
  if (!data) return null;
  const { bytes, url, aac = false } = data;
  const nothing = { bytes, element: null, width: 0, height: 0, length: 0 };
  if (data.files) return { ...nothing, files: data.files, element: archiveListing(data.files), problem: '' };
  if (data.files === null) return { ...nothing, problem: 'This archive cannot be read. The file may be damaged.' };
  if (url === null || kind === 'archive') return { ...nothing, problem: `This ${NAMES[kind]} is too large to be shown here.` };
  if (kind === 'font') {
    try {
      const font = await loadFont(url, data.font ?? null);
      return { ...nothing, font, element: fontSpecimen(font, key), problem: '' };
    } catch {
      return { ...nothing, problem: 'This font cannot be shown. The file may be damaged.' };
    }
  }
  const element = kind === 'image'
    ? h('img', { attributes: { alt: label, draggable: 'false' } })
    : h(kind, { attributes: { 'aria-label': label } });
  try {
    const found = element instanceof HTMLImageElement ? await loadImage(element, url) : await loadPlayer(element, url, aac, key, label);
    return { ...nothing, element, problem: '', ...found };
  } catch {
    return { ...nothing, problem: kind === 'image' ? 'This image cannot be shown. The file may be damaged.'
      : `VS Code cannot play this ${NAMES[kind]}. The format is not supported, or the file is damaged.` };
  }
}

function pixels(image: HTMLImageElement): Uint8ClampedArray {
  const canvas = h('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, canvas.width, canvas.height).data;
}

function compare(before: HTMLImageElement, after: HTMLImageElement): Pick<Versions, 'marks' | 'summary'> {
  const { naturalWidth: width, naturalHeight: height } = after;
  if (width !== before.naturalWidth || height !== before.naturalHeight) {
    return { marks: null, summary: 'The image has another size now, so the changed parts are not marked.' };
  }
  if (width * height === 0 || width * height > MAX_PIXELS) return { marks: null, summary: '' };
  // Coarse enough for a single changed pixel to be seen in a large image.
  const cell = Math.max(1, Math.ceil(width / 400));
  const { cells, columns, rows, share } = compareImages(pixels(before), pixels(after), width, height, cell);
  if (share === 0) return { marks: null, summary: 'There is no visible difference between the two images.' };
  const marks = h('canvas', { class: 'marks', attributes: { 'aria-hidden': 'true' } });
  marks.width = columns;
  marks.height = rows;
  // The last cells may go over the edge of the image.
  marks.style.width = `${(100 * columns * cell) / width}%`;
  marks.style.height = `${(100 * rows * cell) / height}%`;
  const context = marks.getContext('2d')!;
  const overlay = context.createImageData(columns, rows);
  cells.forEach((changed, index) => changed && overlay.data.set([255, 0, 144, 150], index * 4));
  context.putImageData(overlay, 0, 0);
  const percent = 100 * share;
  return { marks, summary: `Changed parts are marked in pink: ${percent < 1 ? 'less than 1' : Math.round(percent)}% of the image.` };
}

function comparePlayers(before: Version, after: Version): string {
  const difference = after.length - before.length;
  const known = before.length > 0 && after.length > 0;
  const longer = known && Math.abs(difference) >= 0.05
    ? `It is ${lengthText(Math.abs(difference))} ${difference > 0 ? 'longer' : 'shorter'} now.` : '';
  const resized = before.width !== after.width || before.height !== after.height
    ? `The picture was ${before.width} × ${before.height} and is ${after.width} × ${after.height} now.` : '';
  return [longer, resized].filter(Boolean).join(' ') || (known ? 'Both have the same length. Play them to compare.' : '');
}

/** Takes in the files that were asked for. */
export async function receiveMedia(data: ToPanel & { type: 'media' }): Promise<void> {
  const kind = mediaType(data.path)?.kind ?? 'image';
  const [before, after] = await Promise.all([
    load(data.old, kind, 'play:old', `Old ${NAMES[kind]}`), load(data.new, kind, 'play:new', `New ${NAMES[kind]}`),
  ]);
  let comparison: Pick<Versions, 'marks' | 'summary'> = { marks: null, summary: '' };
  if (before?.font && after?.font) comparison = { marks: null, summary: compareFonts(before.font, after.font) };
  else if (before?.files && after?.files) comparison = { marks: null, summary: archiveChanges(before.files, after.files) };
  else if (before?.element && after?.element) {
    comparison = before.element instanceof HTMLImageElement && after.element instanceof HTMLImageElement
      ? compare(before.element, after.element) : { marks: null, summary: comparePlayers(before, after) };
  }
  loaded.set(keyOf(data.path, data.version), { old: before, new: after, ...comparison });
}

function figure(version: Version, side: Side, alone: boolean, marks: HTMLElement | null, isListed: boolean): HTMLElement {
  const { element, controls, bytes, problem, width, height, length, font, files } = version;
  const about = font?.facts;
  const facts = [!alone && (side === 'old' ? 'Old' : 'New'), about?.name, about?.version && `version ${about.version}`,
    about && `${about.glyphs} glyphs`,
    files && filesText(files.length), length > 0 && lengthText(length), width > 0 && `${width} × ${height}`, files ? `${sizeText(files.reduce((sum, { size }) => sum + size, 0))} unpacked, ${sizeText(bytes)} packed` : sizeText(bytes)];
  return h('figure', { class: font ? 'font' : files ? 'archive' : '' },
    h('figcaption', { class: 'quiet' }, facts.filter(Boolean).join(' · ')),
    element instanceof HTMLImageElement ? h('div', { class: 'picture' }, element, marks) : isListed && element,
    controls,
    problem && h('p', { class: 'quiet' }, problem));
}

/** The versions of a file, the way the user wants to compare them. */
export function mediaPreview(file: FileView, view: CodeView, ask: (path: string, version: string) => void): HTMLElement {
  const { path, media } = file;
  const { version, kind, old, new: fresh } = media!;
  const key = keyOf(path, version);
  const ready = loaded.get(key);
  if (!ready) {
    if (ready === undefined) {
      loaded.set(key, null);
      ask(path, version);
    }
    return h('p', { class: 'note quiet' }, `Loading the ${NAMES[kind]}…`);
  }
  loaded.delete(key);
  loaded.set(key, ready);
  for (const [other, versions] of loaded) {
    if (loaded.size <= KEPT) break;
    versions?.old?.font?.release();
    versions?.new?.font?.release();
    loaded.delete(other);
  }
  const both = old && fresh;
  const sides = (['old', 'new'] as const).filter((side) => ready[side] && (!both || (view !== 'old' && view !== 'new') || view === side));
  const compared = view === 'changes' && sides.length === 2;
  return h('div', { class: 'pictures' },
    sides.length === 0 && h('p', { class: 'quiet' }, `This ${NAMES[kind]} cannot be shown. The file may have changed.`),
    ...sides.map((side) => figure(ready[side]!, side, !both, side === 'new' && compared ? ready.marks : null,
      // The list of changes says it all, so the full ones would only be in the way.
      !(compared && ready.old?.files && ready.new?.files))),
    compared && (typeof ready.summary === 'string' ? ready.summary && h('p', { class: 'quiet summary' }, ready.summary) : ready.summary));
}

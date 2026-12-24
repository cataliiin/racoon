import { compareImages, sizeText } from '../core/images.ts';
import type { CodeView } from '../shared/codeView.ts';
import type { FileView, PictureData, ToPanel } from '../shared/protocol.ts';
import { h } from './dom.ts';

type Side = 'old' | 'new';

interface Picture {
  readonly bytes: number;
  /** Null when it cannot be shown. */
  readonly image: HTMLImageElement | null;
  readonly problem: string;
}

interface Pictures {
  readonly old: Picture | null;
  readonly new: Picture | null;
  /** Lies over the new image, where it differs from the old one. */
  readonly marks: HTMLElement | null;
  readonly summary: string;
}

/** Images already loaded, the last ones used at the end; null while they are on their way. */
const loaded = new Map<string, Pictures | null>();
const KEPT = 6;
/** Comparing more pixels than this would block the page. */
const MAX_PIXELS = 24_000_000;

const keyOf = (path: string, version: string) => `${path}\n${version}`;

async function load(data: PictureData | null, name: string): Promise<Picture | null> {
  if (!data) return null;
  const { bytes, url } = data;
  if (url === null) return { bytes, image: null, problem: 'This image is too large to be shown here.' };
  const image = h('img', { attributes: { alt: name, draggable: 'false' } });
  image.src = url;
  try {
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    // An SVG may have proportions but no size of its own, and would shrink to nothing.
    if (width > 0 && height > 0) {
      image.style.width = `min(${width}px, ${(65 * width) / height}vh)`;
      image.style.aspectRatio = `${width} / ${height}`;
    }
    return { bytes, image, problem: '' };
  } catch {
    return { bytes, image: null, problem: 'This image cannot be shown. The file may be damaged.' };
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

function compare(before: HTMLImageElement, after: HTMLImageElement): Pick<Pictures, 'marks' | 'summary'> {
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

/** Takes in the images that were asked for. */
export async function receivePictures(data: ToPanel & { type: 'pictures' }): Promise<void> {
  const [before, after] = await Promise.all([load(data.old, 'Old image'), load(data.new, 'New image')]);
  const comparison = before?.image && after?.image ? compare(before.image, after.image) : { marks: null, summary: '' };
  loaded.set(keyOf(data.path, data.version), { old: before, new: after, ...comparison });
}

function figure(picture: Picture, side: Side, alone: boolean, marks: HTMLElement | null): HTMLElement {
  const { image, bytes, problem } = picture;
  const size = image && image.naturalWidth > 0 ? `${image.naturalWidth} × ${image.naturalHeight}` : '';
  return h('figure', {},
    h('figcaption', { class: 'quiet' }, [!alone && (side === 'old' ? 'Old' : 'New'), size, sizeText(bytes)].filter(Boolean).join(' · ')),
    image ? h('div', { class: 'picture' }, image, marks) : h('p', { class: 'quiet' }, problem));
}

/** The images of a file, the way the user wants to compare them. */
export function pictures(file: FileView, view: CodeView, ask: (path: string, version: string) => void): HTMLElement {
  const { path, image } = file;
  const { version, old, new: fresh } = image!;
  const key = keyOf(path, version);
  const ready = loaded.get(key);
  if (!ready) {
    if (ready === undefined) {
      loaded.set(key, null);
      ask(path, version);
    }
    return h('p', { class: 'note quiet' }, 'Loading the image…');
  }
  loaded.delete(key);
  loaded.set(key, ready);
  for (const other of loaded.keys()) if (loaded.size > KEPT) loaded.delete(other);
  const both = old && fresh;
  const sides = (['old', 'new'] as const).filter((side) => ready[side] && (!both || (view !== 'old' && view !== 'new') || view === side));
  const marked = view === 'changes' && sides.length === 2;
  return h('div', { class: 'pictures' },
    sides.length === 0 && h('p', { class: 'quiet' }, 'This image cannot be shown. The file may have changed.'),
    ...sides.map((side) => figure(ready[side]!, side, !both, side === 'new' && marked ? ready.marks : null)),
    marked && ready.summary && h('p', { class: 'quiet summary' }, ready.summary));
}

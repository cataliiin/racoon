import { imageType } from './images.ts';

/** Files with something to see, hear or look into instead of lines to read. */
export type MediaKind = 'image' | 'audio' | 'video' | 'font' | 'archive';

const TYPES: ReadonlyMap<string, readonly [MediaKind, string]> = new Map(Object.entries({
  mp3: ['audio', 'audio/mpeg'], wav: ['audio', 'audio/wav'], ogg: ['audio', 'audio/ogg'], oga: ['audio', 'audio/ogg'],
  opus: ['audio', 'audio/ogg'], flac: ['audio', 'audio/flac'], m4a: ['audio', 'audio/mp4'], aac: ['audio', 'audio/aac'],
  weba: ['audio', 'audio/webm'],
  mp4: ['video', 'video/mp4'], m4v: ['video', 'video/mp4'], mov: ['video', 'video/mp4'], webm: ['video', 'video/webm'],
  ogv: ['video', 'video/ogg'], mkv: ['video', 'video/webm'], avi: ['video', 'video/x-msvideo'],
  ttf: ['font', 'font/ttf'], otf: ['font', 'font/otf'], woff: ['font', 'font/woff'], woff2: ['font', 'font/woff2'],
  ...Object.fromEntries(['zip', 'jar', 'war', 'ear', 'aar', 'apk', 'vsix', 'nupkg', 'whl', 'xpi']
    .map((extension) => [extension, ['archive', 'application/zip'] as [MediaKind, string]])),
} satisfies Record<string, [MediaKind, string]>));

export function mediaType(path: string): { readonly kind: MediaKind; readonly type: string } | null {
  const image = imageType(path);
  if (image) return { kind: 'image', type: image };
  const known = TYPES.get(/\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? '');
  return known ? { kind: known[0], type: known[1] } : null;
}

/** Tells whether an MP4 file has AAC sound, which players without the codec leave out in silence. */
export function hasAacSound(content: Uint8Array): boolean {
  const says = (at: number, word: string) => [...word].every((letter, index) => content[at + index] === letter.charCodeAt(0));
  // The kind of each track comes at a fixed distance after the name of its description.
  for (let at = content.indexOf(0x73); at !== -1; at = content.indexOf(0x73, at + 1)) {
    if (content[at + 1] === 0x74 && says(at, 'stsd') && says(at + 16, 'mp4a')) return true;
  }
  return false;
}

export function lengthText(seconds: number): string {
  if (seconds < 9.95) return `${seconds.toFixed(1)} s`;
  const whole = Math.round(seconds);
  const pad = (value: number) => String(value).padStart(2, '0');
  const [hours, minutes] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60];
  return `${hours > 0 ? `${hours}:${pad(minutes)}` : minutes}:${pad(whole % 60)}`;
}

/** First and last character of a run that has no gaps. */
export type CharacterRange = readonly [first: number, last: number];

export interface FontFacts {
  /** Family and style, as the font calls itself. */
  readonly name: string;
  readonly version: string;
  readonly glyphs: number;
  readonly characters: readonly CharacterRange[];
}

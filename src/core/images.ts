/** Images the panel can show, by the end of their name. */
const TYPES: ReadonlyMap<string, string> = new Map(Object.entries({
  png: 'image/png', apng: 'image/apng', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  cur: 'image/x-icon', svg: 'image/svg+xml',
}));

export function imageType(path: string): string | null {
  const extension = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase();
  return (extension && TYPES.get(extension)) || null;
}

/** Differences nobody can see, such as those from saving a photo again. */
const TOLERANCE = 12;

export interface ImageDifference {
  /** One for each cell of the grid laid over the image, row by row: 1 where something changed. */
  readonly cells: Uint8Array;
  readonly columns: number;
  readonly rows: number;
  /** Share of the pixels that changed, from 0 to 1. */
  readonly share: number;
}

/** Compares two images of the same size, given as RGBA bytes. */
export function compareImages(
  before: Uint8ClampedArray, after: Uint8ClampedArray, width: number, height: number, cell = 1,
): ImageDifference {
  const columns = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const cells = new Uint8Array(columns * rows);
  let changed = 0;
  for (let y = 0, at = 0; y < height; y++) {
    for (let x = 0; x < width; x++, at += 4) {
      const alphaBefore = before[at + 3]!;
      const alphaAfter = after[at + 3]!;
      let differs = Math.abs(alphaBefore - alphaAfter) > TOLERANCE;
      // The color of what cannot be seen does not matter.
      for (let channel = 0; channel < 3 && !differs; channel++) {
        differs = Math.abs(before[at + channel]! * alphaBefore - after[at + channel]! * alphaAfter) > TOLERANCE * 255;
      }
      if (!differs) continue;
      changed++;
      cells[Math.floor(y / cell) * columns + Math.floor(x / cell)] = 1;
    }
  }
  return { cells, columns, rows, share: changed / Math.max(1, width * height) };
}

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = bytes / 1024;
  return kilobytes < 1024 ? `${kilobytes.toFixed(kilobytes < 10 ? 1 : 0)} KB` : `${(kilobytes / 1024).toFixed(1)} MB`;
}

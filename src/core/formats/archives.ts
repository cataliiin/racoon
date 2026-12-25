/** A file inside an archive, the way its table of contents describes it. */
export interface ArchivedFile {
  readonly path: string;
  /** Unpacked, in bytes. */
  readonly size: number;
  /** Sum of the content; null when the archive keeps it secret. */
  readonly sum: number | null;
}

export interface ArchiveChange {
  readonly kind: 'added' | 'deleted' | 'changed' | 'unknown';
  readonly path: string;
  readonly oldSize: number | null;
  readonly newSize: number | null;
}

const END = 0x06054b50;
const END_64 = 0x06064b50;
const LOCATOR_64 = 0x07064b50;
const ENTRY = 0x02014b50;
const FULL = 0xffffffff;

function nameOf(bytes: Uint8Array): string {
  let name: string;
  try {
    name = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    name = new TextDecoder('latin1').decode(bytes);
  }
  // Marks that are not seen could make a name look like another.
  return name.replace(/[\p{Cc}\p{Cf}]/gu, (mark) => `\\u{${mark.codePointAt(0)!.toString(16)}}`);
}

/** Reads only the table of contents of a ZIP file, nothing is unpacked; null when it is damaged. */
export function readArchive(content: Uint8Array): ArchivedFile[] | null {
  const view = new DataView(content.buffer, content.byteOffset, content.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const u64 = (at: number) => Number(view.getBigUint64(at, true));
  try {
    let end = content.length - 22;
    const first = Math.max(0, end - 0xffff);
    // A comment of any length may follow.
    while (end >= first && (u32(end) !== END || end + 22 + u16(end + 20) > content.length)) end--;
    if (end < first) return null;
    let [count, size] = [u16(end + 10), u32(end + 12)];
    if (end >= 20 && u32(end - 20) === LOCATOR_64) {
      // Something put before the archive moves everything, so the usual place is tried too.
      end = [u64(end - 12), end - 76].find((at) => at >= 0 && at < end && u32(at) === END_64) ?? -1;
      if (end < 0) return null;
      [count, size] = [u64(end + 32), u64(end + 40)];
    }
    const files: ArchivedFile[] = [];
    let at = end - size;
    let found = 0;
    for (; at < end; found++) {
      if (u32(at) !== ENTRY) return null;
      const [names, extras, comment] = [u16(at + 28), u16(at + 30), u16(at + 32)];
      const last = at + 46 + names + extras;
      if (last + comment > end) return null;
      let unpacked = u32(at + 24);
      for (let extra = at + 46 + names; unpacked === FULL && extra + 12 <= last; extra += 4 + u16(extra + 2)) {
        if (u16(extra) === 1) unpacked = u64(extra + 4);
      }
      const sum = u32(at + 16);
      const isSecret = (u16(at + 8) & 1) === 1 && sum === 0 && unpacked > 0;
      files.push({ path: nameOf(content.subarray(at + 46, at + 46 + names)), size: unpacked, sum: isSecret ? null : sum });
      at = last + comment;
    }
    return found === count ? withoutFullFolders(files) : null;
  } catch {
    return null;
  }
}

/** Folders are seen from the files in them; only the empty ones need a line. */
function withoutFullFolders(files: readonly ArchivedFile[]): ArchivedFile[] {
  const folders = new Set<string>();
  for (const { path } of files) {
    for (let slash = path.lastIndexOf('/', path.length - 2); slash > 0; slash = path.lastIndexOf('/', slash - 1)) {
      const folder = path.slice(0, slash + 1);
      if (folders.has(folder)) break;
      folders.add(folder);
    }
  }
  return files.filter(({ path }) => !folders.has(path)).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

/** An archive may hold the same name twice, and each one counts. */
function byName(files: readonly ArchivedFile[]): Map<string, ArchivedFile> {
  const found = new Map<string, ArchivedFile>();
  const times = new Map<string, number>();
  for (const file of files) {
    const time = times.get(file.path) ?? 0;
    times.set(file.path, time + 1);
    found.set(`${file.path}\n${time}`, file);
  }
  return found;
}

/** What is not the same, by name; `same` counts the others. */
export function compareArchives(before: readonly ArchivedFile[], after: readonly ArchivedFile[]): { changes: ArchiveChange[]; same: number } {
  const [old, now] = [byName(before), byName(after)];
  const changes: ArchiveChange[] = [];
  let same = 0;
  for (const key of [...new Set([...old.keys(), ...now.keys()])].sort()) {
    const [was, is] = [old.get(key), now.get(key)];
    const change = { path: (was ?? is)!.path, oldSize: was?.size ?? null, newSize: is?.size ?? null };
    if (!was) changes.push({ kind: 'added', ...change });
    else if (!is) changes.push({ kind: 'deleted', ...change });
    else if (was.size !== is.size) changes.push({ kind: 'changed', ...change });
    else if (was.sum === null || is.sum === null) changes.push({ kind: 'unknown', ...change });
    else if (was.sum !== is.sum) changes.push({ kind: 'changed', ...change });
    else same++;
  }
  return { changes, same };
}

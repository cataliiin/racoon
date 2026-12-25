import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { readArchive } from '../../core/formats/archives.ts';
import { readFont } from '../../core/formats/fonts.ts';
import { hasAacSound, type MediaKind, mediaType } from '../../core/formats/media.ts';
import { type FileChange, wholeBlock } from '../../core/types.ts';
import { readOldFile } from '../../git/snapshot.ts';
import type { ReviewSession } from '../session.ts';
import type { FileView, MediaData } from '../../shared/protocol.ts';

/** Images saved as text, such as SVG, have a preview on top of their code. */
export function versionsOf(file: FileChange): FileView['media'] {
  const media = mediaType(file.path);
  if (!media || (!wholeBlock(file) && media.type !== 'image/svg+xml')) return null;
  return { kind: media.kind, version: `${file.oldBlob}:${file.newBlob}`, old: file.status !== 'added', new: file.status !== 'deleted' };
}

const MAX_BYTES: Record<MediaKind, number> = { image: 20_000_000, audio: 50_000_000, video: 50_000_000, font: 20_000_000, archive: 50_000_000 };

/** Both versions of a file, ready to be shown by a page that cannot read files. */
export async function mediaOf(
  session: ReviewSession, name: string,
): Promise<{ old: MediaData | null; new: MediaData | null }> {
  const file = session.findFile(name);
  const versions = file && versionsOf(file);
  const media = mediaType(name);
  if (!versions || !media) return { old: null, new: null };
  const limit = MAX_BYTES[media.kind];
  const { root } = session.repository;
  const target = path.join(root, file.path);
  const packed = (content: Buffer): MediaData => ({
    bytes: content.length,
    url: content.length > limit || media.kind === 'archive' ? null : `data:${media.type};base64,${content.toString('base64')}`,
    ...(media.type === 'video/mp4' && hasAacSound(content) && { aac: true }),
    ...(media.kind === 'font' && content.length <= limit && { font: readFont(content) }),
    ...(media.kind === 'archive' && content.length <= limit && { files: readArchive(content) }),
  });
  const [before, after] = await Promise.all([
    versions.old ? readOldFile(root, session.snapshot.base, file.oldPath ?? file.path).catch(() => null) : null,
    // A link could lead out of the project.
    versions.new ? lstat(target).then((info) => !info.isFile() ? null
      : info.size > limit ? { bytes: info.size, url: null } : readFile(target).then(packed)).catch(() => null) : null,
  ]);
  return { old: before && packed(before.content), new: after };
}

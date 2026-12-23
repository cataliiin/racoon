export interface Folder {
  /** Without a slash at the end. */
  readonly path: string;
  /** Several names when each folder holds nothing but the next one. */
  readonly name: string;
  readonly children: readonly (Folder | string)[];
}

interface Building {
  path: string;
  name: string;
  children: (Building | string)[];
}

/**
 * Groups files by folder. Everything stays in the order it came in, so that going
 * through the review goes down the list.
 */
export function fileTree(paths: readonly string[]): (Folder | string)[] {
  const root: Building = { path: '', name: '', children: [] };
  const folders = new Map<string, Building>([['', root]]);
  const folderOf = (file: string): Building => {
    const end = file.lastIndexOf('/');
    const path = end < 0 ? '' : file.slice(0, end);
    const known = folders.get(path);
    if (known) return known;
    const created: Building = { path, name: path.slice(path.lastIndexOf('/') + 1), children: [] };
    folders.set(path, created);
    folderOf(path).children.push(created);
    return created;
  };
  for (const path of paths) folderOf(path).children.push(path);

  const joined = (folder: Building): Folder => {
    const [only] = folder.children;
    if (folder.children.length === 1 && typeof only === 'object') {
      const inner = joined(only);
      return { ...inner, name: `${folder.name}/${inner.name}` };
    }
    return { ...folder, children: folder.children.map((child) => (typeof child === 'string' ? child : joined(child))) };
  };
  return root.children.map((child) => (typeof child === 'string' ? child : joined(child)));
}

export function filesIn(folder: Folder): string[] {
  return folder.children.flatMap((child) => (typeof child === 'string' ? child : filesIn(child)));
}

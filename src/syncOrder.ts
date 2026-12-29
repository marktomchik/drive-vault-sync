import { LocalFileMeta, RemoteFileMeta } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_RECENT_FIRST_DAYS = 14;

/** Latest known change of a note on either side; 0 when unknown. */
export function changedAt(local?: Pick<LocalFileMeta, "mtime">, remote?: Partial<RemoteFileMeta>): number {
  let time = 0;
  if (local?.mtime) time = Math.max(time, local.mtime);
  if (remote) time = Math.max(time, remote.mtime || 0, remote.updatedAt || 0, remote.deletedAt || 0);
  return time;
}

/** Paths changed within `days` come first, newest first; every other path keeps its usual order. */
export function recentFirst(
  paths: string[],
  local: Record<string, LocalFileMeta> | undefined,
  files: Record<string, RemoteFileMeta> | undefined,
  now = Date.now(),
  days = DEFAULT_RECENT_FIRST_DAYS
): string[] {
  if (!Number.isFinite(days) || days <= 0) return paths;
  const since = now - days * DAY_MS;
  const recent: { path: string; time: number }[] = [];
  const rest: string[] = [];
  for (const path of paths) {
    const time = changedAt(local?.[path], files?.[path]);
    if (time >= since) recent.push({ path, time });
    else rest.push(path);
  }
  recent.sort((a, b) => b.time - a.time);
  return [...recent.map((item) => item.path), ...rest];
}

/** Same order for a list of cloud entries (used when a device downloads the whole cloud copy). */
export function recentFirstMetas(metas: RemoteFileMeta[], now = Date.now(), days = DEFAULT_RECENT_FIRST_DAYS): RemoteFileMeta[] {
  const byPath = new Map(metas.map((meta) => [meta.path, meta]));
  return recentFirst([...byPath.keys()], undefined, Object.fromEntries(byPath), now, days).map((path) => byPath.get(path)!);
}

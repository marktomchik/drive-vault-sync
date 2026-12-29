import type { SyncStatus } from "./types";

/** What the status bar and the settings card tell the user, most important first. */
export type OverallState = "disconnected" | "syncing" | "first-sync" | "offline" | "error" | "decisions" | "failed" | "synced" | "not-synced";

export function overallState(input: {
  connected: boolean;
  syncing: boolean;
  firstSyncDone: boolean;
  status?: SyncStatus;
  failures: number;
}): OverallState {
  const { status } = input;
  if (!input.connected) return "disconnected";
  if (input.syncing) return "syncing";
  if (!input.firstSyncDone) return "first-sync";
  if (status?.state === "error") return status.offline ? "offline" : "error";
  if (waitingDecisions(status) > 0) return "decisions";
  if (input.failures > 0) return "failed";
  // Clearing the list of failed files does not sync them.
  return status?.lastFinishedAt && !status.lastSummary?.errors ? "synced" : "not-synced";
}

/** Conflicts the user postponed in the last sync: both versions still exist and the note is not synced. */
export function waitingDecisions(status?: SyncStatus): number {
  return status?.lastSummary?.conflicts ?? 0;
}

export function statusIcon(state: OverallState): string {
  switch (state) {
    case "disconnected":
    case "offline": return "cloud-off";
    case "syncing": return "refresh-cw";
    case "first-sync": return "cloud-cog";
    case "error": return "alert-circle";
    case "decisions":
    case "failed": return "alert-triangle";
    case "synced": return "check-circle";
    case "not-synced": return "cloud";
  }
}

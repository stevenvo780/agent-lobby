/**
 * Across hosts a workspace ID is only unique with its host: two daemons can
 * hand out the same one, and agents without a workspace would share one room.
 * Ids are qualified as `host + SEPARATOR + id`; the separator cannot be typed.
 */
const SEPARATOR = "\u001f";

export function qualify(hostId: string, workspaceId: string | null | undefined): string {
  return `${hostId}${SEPARATOR}${workspaceId ?? ""}`;
}

/** The host a qualified workspace ID belongs to; null for one that is not qualified. */
export function hostOfWorkspace(workspaceId: string): string | null {
  const at = workspaceId.indexOf(SEPARATOR);
  return at < 0 ? null : workspaceId.slice(0, at);
}

/** The workspace ID as its own daemon knows it; an unqualified one is returned as it is. */
export function localWorkspaceId(workspaceId: string): string {
  const at = workspaceId.indexOf(SEPARATOR);
  return at < 0 ? workspaceId : workspaceId.slice(at + SEPARATOR.length);
}

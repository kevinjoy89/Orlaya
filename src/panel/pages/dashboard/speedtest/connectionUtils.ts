/**
 * Connection credential helpers for the speedtest console
 *
 * @author Orlaya
 * @since 2026-12-16
 */

/**
 * Minimal connection shape needed to decide whether a credential is selectable
 */
export interface ConnectionActivityLike {
  isActive?: boolean;
}

/**
 * Keep only enabled connection credentials
 *
 * A credential without an explicit isActive flag is treated as enabled, matching
 * the toggle semantics used across the dashboard
 *
 * @param connections Raw connection list fetched from the providers store
 * @return Connections whose isActive flag is not explicitly false
 */
export function filterEnabledConnections<T extends ConnectionActivityLike>(
  connections: T[] | null | undefined
): T[] {
  if (!Array.isArray(connections)) return [];
  return connections.filter((connection) => connection.isActive !== false);
}

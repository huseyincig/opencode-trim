/**
 * Forgets all mesh state for a session. With an explicit `directory`, remote leases, interventions and
 * peer callbacks are limited to that directory (an invalid directory is a no-op, never widened);
 * omitted `directory` keeps the legacy global behavior.
 */
export declare function forgetMeshSession(sessionID: string, directory?: string): void;

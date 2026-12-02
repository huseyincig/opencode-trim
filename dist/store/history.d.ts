import type { DatabaseSync } from 'node:sqlite';
import { type StoreContext } from './util.ts';
/** Split a user query into quoted FTS5 phrase tokens; never passes raw operators. */
export declare function buildMatchQuery(query: unknown): string;
export declare function createHistoryRepo(db: DatabaseSync, ctx: StoreContext): {
    archive(record: any): {
        inserted: boolean;
    };
    updateContextAfter(project: unknown, eventId: unknown, tokens: unknown): {
        updated: boolean;
    };
    search({ project, query, scope, recent, section, sessionID, days, limit, maxSnippetChars: snip, fullSection, now }?: {
        project?: string;
        query?: string;
        scope?: "project" | "all";
        recent?: boolean;
        section?: string | null;
        sessionID?: string | null;
        days?: number | null;
        limit?: number;
        maxSnippetChars?: number;
        fullSection?: boolean;
        now?: number;
    }): any[];
    recentWork({ project: targetProject, limit, maxChars, now }?: {
        project?: string;
        limit?: number;
        maxChars?: number;
        now?: number;
    }): string | null;
    stats(statsProject: unknown, now?: number): {
        summaries: number;
        lastSummaryAt: number | null;
    };
    pruneHistory(cutoff: number, project: string): number;
};

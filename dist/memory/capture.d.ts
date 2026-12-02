/**
 * OpenCode V2 incremental capture adapter with bounded queue, V2.4.3 PromptInput.Prompt
 * correlation, verified shell tool-call correlation, child/automation isolation, and
 * honest capability reporting (fullHistoryApi: false).
 */
import type { CaptureEnvelope, TameCapabilities } from './types.ts';
export declare const TAME_SUBSCRIBED_EVENTS: readonly string[];
export interface TameLifecycleEvent {
    readonly type: 'session.forked' | 'session.deleted' | 'session.moved' | 'session.revert.committed' | 'session.execution.failed' | 'session.execution.interrupted' | 'session.agent.selected' | 'session.permissions';
    readonly sessionID: string;
    readonly parentID?: string;
    readonly revertTo?: string;
    readonly movedFromDirectory?: string;
    readonly movedToDirectory?: string;
    readonly agent?: string;
    readonly sourceTime?: number;
    readonly sequence?: string;
    readonly observedAt: number;
}
export interface TameCaptureOptions {
    readonly namespace: string;
    readonly projectID: string;
    readonly includeSubagents?: boolean;
    readonly includeAutomations?: boolean;
    readonly maxQueueItems?: number;
    readonly maxQueueBytes?: number;
    readonly resolveMessageFallback?: (sessionID: string, messageID: string) => Promise<{
        text: string;
        synthetic?: boolean;
    } | null>;
    readonly isChildSession?: (sessionID: string, event: any) => Promise<boolean>;
    readonly onEnvelope: (envelope: CaptureEnvelope) => Promise<void> | void;
    readonly onLifecycle?: (event: TameLifecycleEvent) => Promise<void> | void;
}
export declare function createTameCapture(opts: TameCaptureOptions): {
    stagePrompt(input: {
        sessionID: string;
        messageID: string;
        text?: string;
        prompt?: unknown;
        synthetic?: boolean;
        metadata?: Record<string, unknown>;
    }): void;
    /** Correlate exact shell toolName, command, and exitCode from tool.execute.after. */
    observeToolAfter(input: {
        sessionID: string;
        callID: string;
        toolName: string;
        command?: string;
        exitCode?: number;
    }): void;
    forgetSession(sid: string): void;
    handleEvent(e: any): Promise<void>;
    flush(): Promise<void>;
    markSessionMovedOut(sessionID: string, movedAt: number, sequence?: string): void;
    clearSessionMovedOut(sessionID: string): void;
    dispose(): void;
    stats(): {
        queued: number;
        queueBytes: number;
        droppedCount: number;
        gapCount: number;
        activeExecutions: number;
        stagedBuckets: number;
        stagedBytes: number;
    };
    setCapabilities(next: {
        eventStream?: boolean;
        promptHook?: boolean;
    }): void;
    capabilities(): TameCapabilities;
};

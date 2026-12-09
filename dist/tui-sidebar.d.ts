import { type CompositionShares, type HealthState, type SidebarDetailLine, type SidebarStatRow } from "./tui-snapshot.ts";
export declare function buildSidebarModel(raw: any, now?: number, options?: any): {
    hasData: boolean;
    context: {
        known: boolean;
        percent: number | null;
        percentText: string;
        usedText: string;
        limitText: string;
        pairText: string;
        ratio: number | null;
        over: number;
        isCapped: boolean;
        modelLimitText: string | null;
        parts: string[];
        detailParts: string[];
    };
    composition: CompositionShares;
    health: {
        state: HealthState;
        label: HealthState;
        tone: string;
    };
    sessionAge: string | null;
    activity: {
        parts: string[];
        text: string;
        tone: string;
    };
    detailLines: SidebarDetailLine[];
    normalRows: SidebarStatRow[];
    detailRows: SidebarStatRow[];
    segments: (width: number) => import("./tui-snapshot.ts").BarSegments;
};

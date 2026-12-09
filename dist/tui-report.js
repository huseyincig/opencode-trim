// Pure ASCII gain & status report for the /trim TUI slash command. No host, server or I/O imports.
import { fmtChars, fmtCount } from "./tui-format.js";
import { TRIM_VERSION, deriveCachePolicy, normalizeSnapshot } from "./tui-snapshot.js";
import { totalSaved } from "./tui-metrics.js";
import { buildSidebarModel } from "./tui-sidebar.js";
function topToolsLine(snap) {
    const diag = snap.context.diagnostics;
    const bd = snap.context.breakdown;
    if (diag && Array.isArray(diag.topTools) && diag.topTools.length > 0) {
        const toolDenom = Math.max(1, bd?.toolChars ?? diag.topTools.reduce((a, t) => a + t.chars, 0));
        const topParts = diag.topTools.map((t) => `${t.name} ${Math.round((t.chars / toolDenom) * 100)}% (${fmtChars(t.chars)})`);
        return `Top tools: ${topParts.join(" | ")}`;
    }
    return null;
}
function overheadLines(snap) {
    const diag = snap.context.diagnostics;
    const bd = snap.context.breakdown;
    const sysChars = bd?.systemChars ?? 0;
    const schemaChars = diag?.toolSchemaChars ?? 0;
    const toolCount = diag?.toolCount ?? 0;
    const sysTok = Math.round(sysChars / 3);
    const schemaTok = Math.round(schemaChars / 3);
    const budgetTok = snap.context.usableTokens ?? snap.context.limitTokens;
    const sysPct = budgetTok && budgetTok > 0 ? Math.round((sysTok / budgetTok) * 100) : null;
    if (sysTok >= 15000 || (sysPct !== null && sysPct >= 20)) {
        const pctStr = sysPct !== null ? `${sysPct}% of budget; ` : "";
        return [`Overhead alert: system+tools ~${fmtCount(sysTok)} tok (${pctStr}${fmtCount(toolCount)} tool schemas ~${fmtCount(schemaTok)} tok)`];
    }
    if (toolCount > 0 && sysTok > 0) {
        return [`Overhead: system+tools ~${fmtCount(sysTok)} tok (${fmtCount(toolCount)} tool schemas ~${fmtCount(schemaTok)} tok)`];
    }
    return [];
}
function compactionCheckLine(snap) {
    const ver = snap.compaction.verification;
    if (!ver)
        return null;
    const bt = snap.compaction.beforeTokens;
    const at = snap.compaction.afterTokens;
    const pair = bt !== null && at !== null ? `${fmtCount(bt)} -> ${fmtCount(at)}` : "";
    if (ver === "effective") {
        const dropPct = bt && bt > 0 && at !== null ? `-${Math.round(((bt - at) / bt) * 100)}%` : "";
        const detail = [dropPct, pair].filter(Boolean).join(", ");
        return `Compaction check: effective${detail ? ` (${detail})` : ""}`;
    }
    if (ver === "under-reduced") {
        const ar = snap.compaction.afterRatio !== null ? `, still ${Math.round(snap.compaction.afterRatio * 100)}%` : "";
        return `Compaction check: WARNING under-reduced (${pair}${ar})`;
    }
    if (ver === "grew")
        return `Compaction check: WARNING grew (${pair})`;
    return null;
}
function preStatsVault(snap) {
    if ((snap.memory.sessionSavedChars ?? 0) !== 0)
        return { chars: 0, refs: 0 };
    return { chars: snap.memory.sessionVaultChars ?? 0, refs: snap.memory.sessionVaultRefs ?? 0 };
}
function resolveSavingsTotals(snap) {
    const pre = preStatsVault(snap);
    const shSaved = Math.max(snap.shell.savedChars ?? 0, snap.memory.sessionShellSavedChars ?? 0);
    const fiSaved = Math.max(snap.filtering.savedChars ?? 0, snap.memory.sessionFilterSavedChars ?? 0);
    const prSaved = Math.max(snap.pruning.totalRemovedChars ?? snap.pruning.removedChars ?? 0, snap.memory.sessionPruneSavedChars ?? 0, pre.chars);
    const prDrops = Math.max(snap.pruning.totalDrops ?? snap.pruning.drops ?? 0, snap.memory.sessionPruneDrops ?? 0, pre.chars > 0 ? pre.refs : 0);
    const shRuns = snap.shell.runs ?? 0;
    const fiRuns = snap.filtering.runs ?? 0;
    const total = Math.max(shSaved + fiSaved + prSaved, totalSaved(snap) ?? 0, snap.memory.sessionSavedChars ?? 0, snap.memory.sessionVaultChars ?? 0);
    return { shSaved, fiSaved, prSaved, prDrops, shRuns, fiRuns, total };
}
function resolveSavingsCalibration(snap) {
    const rawCpt = snap.context.charsPerToken;
    const hasCalib = rawCpt !== null && rawCpt !== undefined && rawCpt >= 1.5 && rawCpt <= 6.0;
    return { hasCalib, cpt: hasCalib ? rawCpt : 3 };
}
function formatActivityLine(known, count, saved, noun) {
    if (!known)
        return "off";
    if (count > 0 || saved === 0)
        return `${fmtCount(count)} ${noun} (-${fmtChars(saved)} chars)`;
    return `-${fmtChars(saved)} chars (persisted)`;
}
function savingsTotalsLine(total, hasCalib, cpt) {
    const estTok = Math.round(total / cpt);
    const calibNote = hasCalib ? `, calibrated ${cpt.toFixed(1)} chars/tok` : "";
    return `Savings: -${fmtChars(total)} chars (~${fmtCount(estTok)} tokens${calibNote})`;
}
function cacheLine(snap) {
    const rawHit = snap.cache.hitRate;
    const cachePol = deriveCachePolicy(snap);
    if (cachePol && rawHit !== null && rawHit !== undefined && rawHit >= 0 && rawHit <= 1) {
        return `Cache: ${cachePol} (${Math.round(rawHit * 100)}% hit)`;
    }
    return null;
}
function compactionsLine(snap, model) {
    const compReduced = Math.max(snap.compaction.totalReducedTokens ?? 0, snap.compaction.reducedTokens !== null && snap.compaction.reducedTokens > 0 ? snap.compaction.reducedTokens : 0, snap.memory.sessionCompactionReducedTokens ?? 0);
    if (!(compReduced > 0))
        return null;
    const compRow = model.detailRows.find((r) => r.key === "compactions");
    return `Compactions: ${compRow ? compRow.parts[0] : "session"} (-${fmtCount(compReduced)} tokens reclaimed)`;
}
function activeShellLine(snap) {
    const activeShell = snap.shell.active ?? 0;
    if (!(activeShell > 0))
        return null;
    const fmtSec = (ms) => ms >= 60_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.max(0, Math.round(ms / 1000))}s`;
    const items = (snap.shell.activeItems ?? []).slice(0, 3).map((it) => `${it.label} ${fmtSec(it.elapsedMs)}`);
    return `Active shell: ${fmtCount(activeShell)}${items.length ? ` (${items.join(", ")})` : ""}`;
}
function recallsLine(snap) {
    const recalls = snap.memory.recalls ?? 0;
    if (!(recalls > 0))
        return null;
    return `  recalls: ${fmtCount(recalls)} (${fmtCount(snap.memory.recallHits ?? 0)} hit, ${fmtCount(snap.memory.recallMisses ?? 0)} miss)`;
}
function savingsLines(snap, model) {
    const lines = [];
    const totals = resolveSavingsTotals(snap);
    const calibration = resolveSavingsCalibration(snap);
    lines.push(savingsTotalsLine(totals.total, calibration.hasCalib, calibration.cpt));
    lines.push(`  shell: ${formatActivityLine(snap.shell.known, totals.shRuns, totals.shSaved, "runs")}`);
    lines.push(`  filter: ${formatActivityLine(snap.filtering.known, totals.fiRuns, totals.fiSaved, "runs")}`);
    lines.push(`  prune: ${formatActivityLine(snap.pruning.known, totals.prDrops, totals.prSaved, "drops")}`);
    const cache = cacheLine(snap);
    if (cache)
        lines.push(cache);
    const compactions = compactionsLine(snap, model);
    if (compactions)
        lines.push(compactions);
    const shell = activeShellLine(snap);
    if (shell)
        lines.push(shell);
    const recalls = recallsLine(snap);
    if (recalls)
        lines.push(recalls);
    return lines;
}
function tameLine(snap) {
    if (snap?.memory?.tame?.enabled !== true)
        return null;
    const t = snap.memory.tame;
    const flags = [];
    if (t.gapUnknown)
        flags.push("gap");
    if (t.budgetBlocked)
        flags.push("budget");
    if (t.promptHookRegistered === false)
        flags.push("no-prompt-hook");
    if (t.streamConnected === false)
        flags.push("stream-down");
    const suffix = flags.length > 0 ? ` [${flags.join(", ")}]` : "";
    if (t.mode === "observe") {
        return `TAME: observe (${t.health}) | ${fmtCount(t.accepted)} observed, ${fmtCount(t.candidates)} pending${suffix}`;
    }
    return `TAME: ${t.mode} (${t.health}) | ${fmtCount(t.active)} active, ${fmtCount(t.candidates)} pending, ${fmtCount(t.conflicts)} conflicts${suffix}`;
}
export function buildGainReport(raw, now = Date.now(), options = {}) {
    const snap = normalizeSnapshot(raw);
    const model = buildSidebarModel(raw, now, options);
    const lines = [`Trim v${TRIM_VERSION} (${model.health.label})`];
    lines.push(`Context: ${model.context.detailParts.join(" | ")}`);
    if (model.composition.known) {
        lines.push(`Composition (est): sys ${model.composition.sysText} | chat ${model.composition.chatText} | tools ${model.composition.toolsText}`);
    }
    if (snap) {
        const top = topToolsLine(snap);
        if (top)
            lines.push(top);
        lines.push(...overheadLines(snap));
        const check = compactionCheckLine(snap);
        if (check)
            lines.push(check);
        lines.push(...savingsLines(snap, model));
    }
    for (const d of model.detailLines) {
        lines.push(`${d.text}`);
    }
    const tame = tameLine(snap);
    if (tame)
        lines.push(tame);
    lines.push("Tip: /trim minimal | normal | detail | toggle | flush");
    return lines.join("\n");
}

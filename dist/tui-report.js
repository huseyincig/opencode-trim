// Pure ASCII gain & status report for the /trim TUI slash command. No host, server or I/O imports.
import { fmtChars, fmtCount } from "./tui-format.js";
import { TRIM_VERSION, deriveCachePolicy, normalizeSnapshot } from "./tui-snapshot.js";
import { totalSaved } from "./tui-metrics.js";
import { buildSidebarModel } from "./tui-sidebar.js";
export function buildGainReport(raw, now = Date.now(), options = {}) {
    const snap = normalizeSnapshot(raw);
    const model = buildSidebarModel(raw, now, options);
    const lines = [`Trim v${TRIM_VERSION} (${model.health.label})`];
    lines.push(`Context: ${model.context.detailParts.join(" | ")}`);
    if (model.composition.known) {
        lines.push(`Composition (est): sys ${model.composition.sysText} | chat ${model.composition.chatText} | tools ${model.composition.toolsText}`);
    }
    if (snap) {
        const diag = snap.context.diagnostics;
        const bd = snap.context.breakdown;
        if (diag && Array.isArray(diag.topTools) && diag.topTools.length > 0) {
            const toolDenom = Math.max(1, bd?.toolChars ?? diag.topTools.reduce((a, t) => a + t.chars, 0));
            const topParts = diag.topTools.map((t) => `${t.name} ${Math.round((t.chars / toolDenom) * 100)}% (${fmtChars(t.chars)})`);
            lines.push(`Top tools: ${topParts.join(" | ")}`);
        }
        const sysChars = bd?.systemChars ?? 0;
        const schemaChars = diag?.toolSchemaChars ?? 0;
        const toolCount = diag?.toolCount ?? 0;
        const sysTok = Math.round(sysChars / 3);
        const schemaTok = Math.round(schemaChars / 3);
        const budgetTok = snap.context.usableTokens ?? snap.context.limitTokens;
        const sysPct = budgetTok && budgetTok > 0 ? Math.round((sysTok / budgetTok) * 100) : null;
        if (sysTok >= 15000 || (sysPct !== null && sysPct >= 20)) {
            const pctStr = sysPct !== null ? `${sysPct}% of budget; ` : "";
            lines.push(`Overhead alert: system+tools ~${fmtCount(sysTok)} tok (${pctStr}${fmtCount(toolCount)} tool schemas ~${fmtCount(schemaTok)} tok)`);
        }
        else if (toolCount > 0 && sysTok > 0) {
            lines.push(`Overhead: system+tools ~${fmtCount(sysTok)} tok (${fmtCount(toolCount)} tool schemas ~${fmtCount(schemaTok)} tok)`);
        }
        const ver = snap.compaction.verification;
        if (ver) {
            const bt = snap.compaction.beforeTokens;
            const at = snap.compaction.afterTokens;
            const pair = bt !== null && at !== null ? `${fmtCount(bt)} -> ${fmtCount(at)}` : "";
            if (ver === "effective") {
                const dropPct = bt && bt > 0 && at !== null ? `-${Math.round(((bt - at) / bt) * 100)}%` : "";
                const detail = [dropPct, pair].filter(Boolean).join(", ");
                lines.push(`Compaction check: effective${detail ? ` (${detail})` : ""}`);
            }
            else if (ver === "under-reduced") {
                const ar = snap.compaction.afterRatio !== null ? `, still ${Math.round(snap.compaction.afterRatio * 100)}%` : "";
                lines.push(`Compaction check: WARNING under-reduced (${pair}${ar})`);
            }
            else if (ver === "grew") {
                lines.push(`Compaction check: WARNING grew (${pair})`);
            }
        }
        const preStatsVault = (snap.memory.sessionSavedChars ?? 0) === 0 ? (snap.memory.sessionVaultChars ?? 0) : 0;
        const preStatsVaultRefs = (snap.memory.sessionSavedChars ?? 0) === 0 ? (snap.memory.sessionVaultRefs ?? 0) : 0;
        const shSaved = Math.max(snap.shell.savedChars ?? 0, snap.memory.sessionShellSavedChars ?? 0);
        const fiSaved = Math.max(snap.filtering.savedChars ?? 0, snap.memory.sessionFilterSavedChars ?? 0);
        const prSaved = Math.max(snap.pruning.totalRemovedChars ?? snap.pruning.removedChars ?? 0, snap.memory.sessionPruneSavedChars ?? 0, preStatsVault);
        const prDrops = Math.max(snap.pruning.totalDrops ?? snap.pruning.drops ?? 0, snap.memory.sessionPruneDrops ?? 0, preStatsVault > 0 ? preStatsVaultRefs : 0);
        const shRuns = snap.shell.runs ?? 0;
        const fiRuns = snap.filtering.runs ?? 0;
        const sh = snap.shell.known ? (shRuns > 0 || shSaved === 0 ? `${fmtCount(shRuns)} runs (-${fmtChars(shSaved)} chars)` : `-${fmtChars(shSaved)} chars (persisted)`) : "off";
        const fi = snap.filtering.known ? (fiRuns > 0 || fiSaved === 0 ? `${fmtCount(fiRuns)} runs (-${fmtChars(fiSaved)} chars)` : `-${fmtChars(fiSaved)} chars (persisted)`) : "off";
        const pr = snap.pruning.known ? (prDrops > 0 || prSaved === 0 ? `${fmtCount(prDrops)} drops (-${fmtChars(prSaved)} chars)` : `-${fmtChars(prSaved)} chars (persisted)`) : "off";
        const rawCpt = snap.context.charsPerToken;
        const hasCalib = rawCpt !== null && rawCpt !== undefined && rawCpt >= 1.5 && rawCpt <= 6.0;
        const cpt = hasCalib ? rawCpt : 3;
        const total = Math.max(shSaved + fiSaved + prSaved, totalSaved(snap) ?? 0, snap.memory.sessionSavedChars ?? 0, snap.memory.sessionVaultChars ?? 0);
        const estTok = Math.round(total / cpt);
        const calibNote = hasCalib ? `, calibrated ${cpt.toFixed(1)} chars/tok` : "";
        lines.push(`Savings: -${fmtChars(total)} chars (~${fmtCount(estTok)} tokens${calibNote})`);
        lines.push(`  shell: ${sh}`);
        lines.push(`  filter: ${fi}`);
        lines.push(`  prune: ${pr}`);
        const rawHit = snap.cache.hitRate;
        const cachePol = deriveCachePolicy(snap);
        if (cachePol && rawHit !== null && rawHit !== undefined && rawHit >= 0 && rawHit <= 1) {
            lines.push(`Cache: ${cachePol} (${Math.round(rawHit * 100)}% hit)`);
        }
        const compReduced = Math.max(snap.compaction.totalReducedTokens ?? 0, snap.compaction.reducedTokens !== null && snap.compaction.reducedTokens > 0 ? snap.compaction.reducedTokens : 0, snap.memory.sessionCompactionReducedTokens ?? 0);
        if (compReduced > 0) {
            const compRow = model.detailRows.find((r) => r.key === "compactions");
            lines.push(`Compactions: ${compRow ? compRow.parts[0] : "session"} (-${fmtCount(compReduced)} tokens reclaimed)`);
        }
        const activeShell = snap.shell.active ?? 0;
        if (activeShell > 0) {
            const fmtSec = (ms) => ms >= 60_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.max(0, Math.round(ms / 1000))}s`;
            const items = (snap.shell.activeItems ?? []).slice(0, 3).map((it) => `${it.label} ${fmtSec(it.elapsedMs)}`);
            lines.push(`Active shell: ${fmtCount(activeShell)}${items.length ? ` (${items.join(", ")})` : ""}`);
        }
        const recalls = snap.memory.recalls ?? 0;
        if (recalls > 0) {
            lines.push(`  recalls: ${fmtCount(recalls)} (${fmtCount(snap.memory.recallHits ?? 0)} hit, ${fmtCount(snap.memory.recallMisses ?? 0)} miss)`);
        }
    }
    for (const d of model.detailLines) {
        lines.push(`${d.text}`);
    }
    if (snap?.memory?.tame?.enabled === true) {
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
            lines.push(`TAME: observe (${t.health}) | ${fmtCount(t.accepted)} observed, ${fmtCount(t.candidates)} pending${suffix}`);
        }
        else {
            lines.push(`TAME: ${t.mode} (${t.health}) | ${fmtCount(t.active)} active, ${fmtCount(t.candidates)} pending, ${fmtCount(t.conflicts)} conflicts${suffix}`);
        }
    }
    lines.push("Tip: /trim minimal | normal | detail | toggle | flush");
    return lines.join("\n");
}

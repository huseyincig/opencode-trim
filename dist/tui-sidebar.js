// Structured sidebar view-model builder for Normal & Detail views. No host, server or I/O imports.
import { fmtAge, fmtChars, fmtCount } from "./tui-format.js";
import { deriveCachePolicy, isObj, n, normalizeSnapshot, } from "./tui-snapshot.js";
import { computeBarSegments, computeCompositionShares, formatSessionCompactSummary, historyOf, nativeLimitOf, nativeOf, totalSaved, } from "./tui-metrics.js";
export function buildSidebarModel(raw, now = Date.now(), options = {}) {
    const snap = normalizeSnapshot(raw);
    const native = nativeOf(options);
    const nativeLimit = nativeLimitOf(options);
    const refNow = n(now) ?? snap?.now ?? Date.now();
    const c = snap?.context ?? null;
    const known = !!(c?.known || native !== null);
    const used = native !== null ? native : (c?.estimatedTokens ?? null);
    const modelLimit = native !== null ? (nativeLimit ?? c?.limitTokens ?? null) : (c?.limitTokens ?? null);
    const usable = c?.usableTokens ?? null;
    const isCapped = usable !== null && usable > 0 && modelLimit !== null && modelLimit > 0 && usable < modelLimit;
    const activeLimit = isCapped ? usable : modelLimit;
    const ratio = known && used !== null && activeLimit !== null && activeLimit > 0
        ? Math.max(0, used) / activeLimit
        : (c?.ratio ?? null);
    const percent = ratio !== null ? Math.min(100, Math.round(ratio * 100)) : null;
    const over = known && used !== null && activeLimit !== null && used > activeLimit ? used - activeLimit : 0;
    const startThreshold = snap?.engine?.thresholds?.start ?? 0.65;
    const forceThreshold = snap?.engine?.thresholds?.force ?? 0.85;
    let healthState = "idle";
    let healthTone = "muted";
    if (ratio !== null) {
        if (over > 0 || ratio >= forceThreshold) {
            healthState = "critical";
            healthTone = "error";
        }
        else if (ratio >= startThreshold) {
            healthState = "caution";
            healthTone = "warning";
        }
        else {
            healthState = "healthy";
            healthTone = "success";
        }
    }
    const usedText = native !== null ? fmtCount(native) : (c?.estimatedTokens !== null && c?.estimatedTokens !== undefined ? "~" + fmtCount(c.estimatedTokens) : "--");
    const limitText = activeLimit !== null && activeLimit > 0 ? fmtCount(activeLimit) : "--";
    const pairText = known && usedText !== "--" ? `${usedText}/${limitText}` : "--";
    const percentText = percent !== null ? `${percent}%` : "--";
    const modelLimitText = modelLimit !== null && modelLimit > 0 ? fmtCount(modelLimit) : null;
    const contextParts = known && usedText !== "--"
        ? [`context ${pairText}`, ...(percent !== null ? [percentText] : [])]
        : ["context --"];
    const contextDetailParts = known && usedText !== "--"
        ? [`context ${pairText}`, ...(percent !== null ? [isCapped && modelLimitText ? `${percentText} (${modelLimitText})` : percentText] : [])]
        : ["context --"];
    const knownSysChars = Math.max(0, c?.lastSystemChars ?? snap?.memory?.sessionLastSystemChars ?? 0);
    const fallbackBreakdown = isObj(options?.messageBreakdown)
        ? {
            systemChars: Math.max(knownSysChars, Math.max(0, n(options.messageBreakdown.systemChars) ?? 0)),
            chatChars: Math.max(0, n(options.messageBreakdown.chatChars) ?? 0),
            toolChars: Math.max(0, n(options.messageBreakdown.toolChars) ?? 0),
        }
        : knownSysChars > 0
            ? { systemChars: knownSysChars, chatChars: 0, toolChars: 0 }
            : null;
    const rawBreakdown = c?.breakdown ?? fallbackBreakdown;
    const composition = computeCompositionShares(rawBreakdown);
    const createdAt = n(options?.sessionCreatedAt) ?? snap?.memory?.sessionFirstAt ?? snap?.since ?? null;
    const sessionAge = createdAt !== null && createdAt > 0 ? fmtAge(Math.max(0, refNow - createdAt)) : null;
    const k = snap?.compaction;
    const hostHist = isObj(options?.compactionBreakdown) ? options.compactionBreakdown : historyOf(options);
    const mem = snap?.memory;
    const sources = [];
    if (k && (k.running === true || k.known)) {
        const a = k.autoEvents ?? 0;
        const mCount = k.manualEvents ?? 0;
        sources.push({
            count: a + mCount,
            auto: a,
            manual: mCount,
            failed: k.failedEvents ?? 0,
            lastAt: k.lastAt,
            lastReason: k.lastReason,
            source: "live",
        });
    }
    if (hostHist && ((n(hostHist.total) ?? 0) > 0 || (n(hostHist.failed) ?? 0) > 0)) {
        sources.push({
            count: n(hostHist.total) ?? 0,
            auto: n(hostHist.auto) ?? 0,
            manual: n(hostHist.manual) ?? 0,
            failed: n(hostHist.failed) ?? 0,
            lastAt: n(hostHist.lastAt),
            lastReason: hostHist.lastReason === "auto" || hostHist.lastReason === "manual" ? hostHist.lastReason : null,
            source: "history",
        });
    }
    if (mem && mem.sessionCompactions !== null && mem.sessionCompactions > 0) {
        sources.push({
            count: mem.sessionCompactions,
            auto: mem.sessionAutoCompactions ?? 0,
            manual: mem.sessionManualCompactions ?? 0,
            failed: 0,
            lastAt: mem.sessionLastCompactionAt,
            lastReason: mem.sessionLastCompactionReason,
            source: "db",
        });
    }
    let best = { count: 0, auto: 0, manual: 0, failed: 0, lastAt: null, lastReason: null, source: "none" };
    let maxFailed = 0;
    let newestAt = null;
    let newestReason = null;
    for (const src of sources) {
        if (src.count > best.count || (src.count === best.count && best.source === "none")) {
            best = src;
        }
        if (src.failed > maxFailed)
            maxFailed = src.failed;
        if (src.lastAt !== null && (newestAt === null || src.lastAt > newestAt)) {
            newestAt = src.lastAt;
            newestReason = src.lastReason;
        }
    }
    const comp = {
        running: k?.running === true,
        count: best.count,
        auto: best.auto,
        manual: best.manual,
        failed: maxFailed,
        lastAt: newestAt ?? best.lastAt,
        lastReason: newestReason ?? best.lastReason,
        source: best.source,
    };
    const liveSaved = snap ? totalSaved(snap) : null;
    const liveDrops = snap?.pruning?.known ? (snap.pruning.totalDrops ?? snap.pruning.drops ?? 0) : 0;
    const dbSessSavedChars = mem?.sessionSavedChars ?? 0;
    const dbSessPruneDrops = mem?.sessionPruneDrops ?? 0;
    const dbSessVaultRefs = mem?.sessionVaultRefs ?? 0;
    const dbSessVaultChars = mem?.sessionVaultChars ?? 0;
    const effectiveSavedChars = Math.max(liveSaved ?? 0, dbSessSavedChars, dbSessVaultChars);
    const effectiveDrops = Math.max(liveDrops, dbSessPruneDrops);
    const liveCompReduced = Math.max(k?.totalReducedTokens ?? 0, k?.reducedTokens !== null && k?.reducedTokens !== undefined && k.reducedTokens > 0 ? k.reducedTokens : 0);
    const compReducedTokens = Math.max(liveCompReduced, mem?.sessionCompactionReducedTokens ?? 0);
    let savedText = "saved 0";
    if (effectiveSavedChars > 0)
        savedText = `saved -${fmtChars(effectiveSavedChars)} chars`;
    else if (effectiveDrops > 0)
        savedText = `saved ${fmtCount(effectiveDrops)} drops`;
    else if (dbSessVaultRefs > 0)
        savedText = `saved ${fmtCount(dbSessVaultRefs)} vault`;
    let activityParts = [];
    let activityTone = "muted";
    if (comp.running) {
        activityParts = ["compacting..."];
        activityTone = "warning";
    }
    else if (healthState === "critical") {
        activityParts = ["compact recommended"];
        activityTone = "muted";
    }
    else if (comp.count > 0) {
        activityParts.push(`${fmtCount(comp.count)} compact`);
        if (comp.lastAt !== null)
            activityParts.push(`${fmtAge(Math.max(0, refNow - comp.lastAt))} ago`);
    }
    else if (savedText !== "saved 0") {
        activityParts = [savedText];
    }
    else {
        activityParts = ["idle"];
    }
    const detailLines = [];
    const sessionParts = [];
    if (sessionAge)
        sessionParts.push(`session ${sessionAge}`);
    const compSummary = formatSessionCompactSummary(comp);
    if (sessionParts.length)
        sessionParts.push(compSummary);
    else
        sessionParts.push(`session --`, compSummary);
    if (comp.failed > 0)
        sessionParts.push(`${fmtCount(comp.failed)} failed`);
    detailLines.push({ key: "session", parts: sessionParts, text: sessionParts.join(" | "), tone: comp.running ? "warning" : "muted" });
    const pruningOn = snap?.engine?.pruning !== false;
    const policy = deriveCachePolicy(snap);
    const showCache = pruningOn && (policy !== null || snap?.pruning?.known === true);
    const effectivePolicy = showCache ? (policy ?? "idle") : null;
    const cacheTone = effectivePolicy === "stable" ? "success" : (effectivePolicy === "open" || effectivePolicy === "bust") ? "warning" : "muted";
    const savedLineParts = effectivePolicy ? [savedText, `cache ${effectivePolicy}`] : [savedText];
    detailLines.push({
        key: "saved",
        parts: [savedText],
        text: savedLineParts.join(" | "),
        tone: "muted",
        cachePolicy: effectivePolicy,
        cacheTone,
    });
    if (mem) {
        if (mem.error) {
            const p = [`memory error ${mem.error}`];
            detailLines.push({ key: "memory", parts: p, text: p[0], tone: "error" });
        }
        else if (mem.enabled === true && mem.active === true) {
            const mParts = [`memory ${fmtCount(mem.summaries ?? 0)} summaries`];
            if (mem.vaultRefs !== null && mem.vaultRefs > 0)
                mParts.push(`${fmtCount(mem.vaultRefs)} vault`);
            else if (mem.dbBytes !== null)
                mParts.push(fmtCount(mem.dbBytes).replace(/k$/, "K"));
            detailLines.push({ key: "memory", parts: mParts, text: mParts.join(" | "), tone: "muted" });
        }
        else if (mem.enabled === true) {
            detailLines.push({ key: "memory", parts: ["memory idle"], text: "memory idle", tone: "muted" });
        }
    }
    const contextShortParts = known && usedText !== "--"
        ? [pairText, ...(percent !== null ? [percentText] : [])]
        : ["--"];
    const contextFullParts = known && usedText !== "--"
        ? [pairText, ...(percent !== null ? [isCapped && modelLimitText ? `${percentText} (${modelLimitText})` : percentText] : [])]
        : ["--"];
    const normalRows = [
        { key: "context", label: "Context", parts: contextShortParts, value: contextShortParts.join(" | "), tone: known ? "base" : "muted" },
        {
            key: "activity",
            label: comp.running || healthState === "critical" ? "Status" : comp.count > 0 ? "Compactions" : "Activity",
            parts: activityParts,
            value: activityParts.join(" | "),
            tone: healthState === "critical" ? "error" : activityTone,
        },
    ];
    const rawCpt = c?.charsPerToken;
    const charsPerTok = rawCpt !== null && rawCpt !== undefined && rawCpt >= 1.5 && rawCpt <= 6.0 ? rawCpt : 3;
    const savedParts = effectiveSavedChars > 0
        ? (effectiveSavedChars >= 3000
            ? [`-${fmtChars(effectiveSavedChars)} chars`, `~${fmtCount(Math.round(effectiveSavedChars / charsPerTok))} tok`]
            : [`-${fmtChars(effectiveSavedChars)} chars`])
        : effectiveDrops > 0
            ? [`${fmtCount(effectiveDrops)} drops`]
            : dbSessVaultRefs > 0
                ? [`${fmtCount(dbSessVaultRefs)} vault`]
                : ["0"];
    const savedValue = savedParts.join(" | ");
    const compRowLabel = compReducedTokens > 0 && !comp.running ? compSummary.replace(/ compact$/, "") : compSummary;
    const compRowParts = [
        compRowLabel,
        ...(compReducedTokens > 0 && !comp.running ? [`-${fmtCount(compReducedTokens)} tok`] : []),
        ...(comp.failed > 0 ? [`${fmtCount(comp.failed)} failed`] : []),
    ];
    const detailRows = [
        { key: "context", label: "Context", parts: contextFullParts, value: contextFullParts.join(" | "), tone: known ? "base" : "muted" },
        { key: "session", label: "Session", parts: [sessionAge ?? "--"], value: sessionAge ?? "--", tone: sessionAge ? "base" : "muted" },
        {
            key: "compactions",
            label: "Compactions",
            parts: compRowParts,
            value: compRowParts.join(" | "),
            tone: comp.running ? "warning" : comp.failed > 0 && comp.count === 0 ? "error" : comp.count > 0 ? "base" : "muted",
        },
        { key: "saved", label: "Saved", parts: savedParts, value: savedValue, tone: savedValue === "0" ? "muted" : "success" },
    ];
    if (effectivePolicy) {
        const rawHit = snap?.cache?.hitRate;
        const hitStr = rawHit !== null && rawHit !== undefined && rawHit >= 0 && rawHit <= 1 ? `${Math.round(rawHit * 100)}% hit` : null;
        const cacheParts = hitStr ? [effectivePolicy, hitStr] : [effectivePolicy];
        detailRows.push({ key: "cache", label: "Cache", parts: cacheParts, value: cacheParts.join(" | "), tone: cacheTone });
    }
    const activeShell = snap?.shell?.active ?? 0;
    if (activeShell > 0) {
        const firstItem = Array.isArray(snap?.shell?.activeItems) ? snap.shell.activeItems[0] : null;
        const fmtSec = (ms) => ms >= 60_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.max(0, Math.round(ms / 1000))}s`;
        const shParts = [`${fmtCount(activeShell)} active`];
        if (firstItem)
            shParts.push(`${firstItem.label} ${fmtSec(firstItem.elapsedMs)}`);
        const hasStale = (snap?.shell?.stale ?? 0) > 0;
        detailRows.push({ key: "shell", label: "Shell", parts: shParts, value: shParts.join(" | "), tone: hasStale ? "warning" : "accent" });
    }
    if (mem) {
        if (mem.error) {
            detailRows.push({ key: "memory", label: "Memory", parts: ["error " + mem.error], value: "error " + mem.error, tone: "error" });
        }
        else if (mem.enabled === true && mem.active === true) {
            const mVals = [`${fmtCount(mem.summaries ?? 0)} sum`];
            if (mem.vaultRefs !== null && mem.vaultRefs > 0)
                mVals.push(`${fmtCount(mem.vaultRefs)} vault`);
            else if (mem.dbBytes !== null)
                mVals.push(fmtCount(mem.dbBytes).replace(/k$/, "K"));
            if (mem.tame && mem.tame.enabled === true) {
                if (mem.tame.health === "degraded")
                    mVals.push("tame degraded");
                else if (mem.tame.mode === "observe")
                    mVals.push(`tame obs ${fmtCount(mem.tame.accepted)}`);
                else
                    mVals.push(`${fmtCount(mem.tame.active)} mem`);
            }
            detailRows.push({ key: "memory", label: "Memory", parts: mVals, value: mVals.join(" | "), tone: mem.tame?.health === "degraded" ? "warning" : "base" });
        }
        else if (mem.enabled === true) {
            detailRows.push({ key: "memory", label: "Memory", parts: ["idle"], value: "idle", tone: "muted" });
        }
    }
    return {
        hasData: snap !== null,
        context: {
            known,
            percent,
            percentText,
            usedText,
            limitText,
            pairText,
            ratio,
            over,
            isCapped,
            modelLimitText,
            parts: contextParts,
            detailParts: contextDetailParts,
        },
        composition,
        health: {
            state: healthState,
            label: healthState,
            tone: healthTone,
        },
        sessionAge,
        activity: {
            parts: activityParts,
            text: activityParts.join(" | "),
            tone: activityTone,
        },
        detailLines,
        normalRows,
        detailRows,
        segments: (width) => computeBarSegments(rawBreakdown, width),
    };
}

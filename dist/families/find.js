import { clean, isImportant } from "./util.js";
export const id = "find";
export const priority = 78;
const PATH_ROW = /^([^\s:][^:\n]{1,260})\/([^/\s:\n][^/\n]{0,120})$/;
export function match(ctx) {
    return ctx.program === "find" || ctx.program === "fd";
}
export function compress(text, _ctx) {
    const lines = clean(text).split("\n");
    if (lines.length < 6)
        return text;
    const out = [];
    let i = 0;
    let grouped = false;
    while (i < lines.length) {
        const line = lines[i];
        if (isImportant(line)) {
            out.push(line);
            i++;
            continue;
        }
        const m = PATH_ROW.exec(line);
        if (m) {
            const dir = m[1];
            const run = [m[2]];
            let j = i + 1;
            while (j < lines.length && !isImportant(lines[j])) {
                const next = PATH_ROW.exec(lines[j]);
                if (!next || next[1] !== dir)
                    break;
                run.push(next[2]);
                j++;
            }
            if (run.length >= 3) {
                grouped = true;
                out.push(`${dir}/:`);
                for (const base of run)
                    out.push(`  ${base}`);
                i = j;
                continue;
            }
        }
        out.push(line);
        i++;
    }
    return grouped ? out.join("\n") : text;
}

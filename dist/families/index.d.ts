export interface CommandFamily {
    id: string;
    priority: number;
    match: (ctx: any) => boolean;
    compress: (text: string, ctx?: any) => string;
}
import * as git from "./git.ts";
import * as mypy from "./mypy.ts";
import * as next from "./next.ts";
import * as gh from "./gh.ts";
import * as find from "./find.ts";
import * as ls from "./ls.ts";
import * as tree from "./tree.ts";
export declare const FAMILIES: readonly {
    id: string;
    priority: number;
    match: typeof tree.match | typeof git.match | typeof ls.match | typeof find.match | typeof gh.match | typeof next.match | typeof mypy.match;
    compress: typeof tree.compress | typeof ls.compress | typeof find.compress | typeof gh.compress | typeof next.compress | typeof mypy.compress | typeof git.compress;
}[];

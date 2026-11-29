import { type FamilyContext } from "./util.ts";
export declare const id = "tree";
export declare const priority = 76;
export declare function match(ctx: FamilyContext): boolean;
export declare function compress(text: string, ctx?: FamilyContext): string;

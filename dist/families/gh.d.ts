import { type FamilyContext } from "./util.ts";
export declare const id = "gh";
export declare const priority = 84;
export declare function match(ctx: FamilyContext): boolean;
export declare function compress(text: string, ctx?: FamilyContext): string;

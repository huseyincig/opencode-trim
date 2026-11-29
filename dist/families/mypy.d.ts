import { type FamilyContext } from "./util.ts";
export declare const id = "mypy";
export declare const priority = 88;
export declare function match(ctx: FamilyContext): boolean;
export declare function compress(text: string, ctx?: FamilyContext): string;

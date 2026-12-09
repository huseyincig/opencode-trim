import { compressLineFamily } from "./util.ts";
/** kubectl: drop wait/spinner rows only; apply/delete outcomes, events and "No resources found" stay. */
export const id: string = "kubectl";
export const priority: number = 60;
const PROGRAMS = new Set(["kubectl", "oc", "minikube", "k3s"]);
const NOISE = [
  /^\s*Waiting for\b/i,
  /^\s*\.{2,}\s*$/,
  /^\s*[-\\|/]\s*$/,
  /^\s*(?:Still waiting)\b.*\.\.\.\s*$/i,
];
export function match(ctx: any): boolean { return PROGRAMS.has(String(ctx?.program ?? "").toLowerCase()); }
export function compress(text: string, ctx?: any): string {
  return compressLineFamily(text, ctx, NOISE, "kubectl");
}

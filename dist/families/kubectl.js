import { compressLineFamily } from "./util.js";
/** kubectl: drop wait/spinner rows only; apply/delete outcomes, events and "No resources found" stay. */
export const id = "kubectl";
export const priority = 60;
const PROGRAMS = new Set(["kubectl", "oc", "minikube", "k3s"]);
const NOISE = [
    /^\s*Waiting for\b/i,
    /^\s*\.{2,}\s*$/,
    /^\s*[-\\|/]\s*$/,
    /^\s*(?:Still waiting)\b.*\.\.\.\s*$/i,
];
export function match(ctx) { return PROGRAMS.has(String(ctx?.program ?? "").toLowerCase()); }
export function compress(text, ctx) {
    return compressLineFamily(text, ctx, NOISE, "kubectl");
}

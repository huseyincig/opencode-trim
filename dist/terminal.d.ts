export declare const SUMMARY: RegExp;
/** Central rule: failure/warning/summary/stack/anchor/code lines (unified with src/diagnostics.ts). */
export declare function importantLine(line: string): boolean;
export declare function stripAnsi(input: string): string;
/**
 * Bounded terminal control-sequence normalizer:
 * - Strips ANSI CSI, OSC (titles/hyperlinks), DCS/APC/PM/SOS, and 2-byte ESC sequences.
 * - Preserves CRLF line breaks while collapsing lone-CR progress overwrites to the
 *   final non-empty frame — without ever dropping an earlier diagnostic CR frame.
 * - Resolves bounded backspace spinner overwrites.
 */
export declare function normalizeTerminalText(input: string): string;
export declare function tokenizeCommand(command: unknown): string[];
/** Finds the first real program token, skipping launchers; package-manager subcommands resolve to the manager. */
export declare function resolveProgram(tokens: readonly string[]): string;

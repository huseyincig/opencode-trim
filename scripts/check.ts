// Cross-platform syntax check across TypeScript sources, compiled dist/ modules, and canonical vendored mesh/ integrity. Exits non-zero on first failure.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root: string = join(dirname(fileURLToPath(import.meta.url)), "..");
const walk = (dir: string, ext: string): string[] => {
  const abs = join(root, dir);
  if (!existsSync(abs)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(rel, ext));
    else if (entry.name.endsWith(ext)) out.push(rel);
  }
  return out;
};
const tsFiles: string[] = ["index.ts", ...walk("src", ".ts")];
const distFiles: string[] = walk("dist", ".js");
const meshFiles: string[] = walk("mesh", ".js");
const guiFiles: string[] = walk("gui-experimental", ".js");
const files: string[] = [...tsFiles, ...distFiles, ...meshFiles, ...guiFiles];

for (const file of files) {
  const r = spawnSync(process.execPath, ["--check", file], { cwd: root, stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`syntax check failed: ${file}`);
    process.exit(r.status ?? 1);
  }
}

// Verify canonical vendored mesh/ against mesh/mesh-manifest.json SHA-256 digests.
const manifestPath = join(root, "mesh", "mesh-manifest.json");
if (!existsSync(manifestPath)) {
  console.error("missing canonical mesh/mesh-manifest.json");
  process.exit(1);
}
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
  protocol?: string;
  wireMajor?: number;
  bridgeRevision?: string;
  files?: Record<string, string>;
};
if (manifest.protocol !== "hi-mesh" || manifest.wireMajor !== 1 || !manifest.files || typeof manifest.files !== "object") {
  console.error(`invalid mesh/mesh-manifest.json header: ${JSON.stringify({ protocol: manifest.protocol, wireMajor: manifest.wireMajor })}`);
  process.exit(1);
}
const manifestEntries = Object.entries(manifest.files);
for (const [rel, expectedHash] of manifestEntries) {
  if (!rel.startsWith("dist/mesh/")) {
    console.error(`unexpected manifest path: ${rel}`);
    process.exit(1);
  }
  const localPath = join(root, "mesh", rel.slice("dist/mesh/".length));
  if (!existsSync(localPath)) {
    console.error(`missing vendored mesh file: ${localPath}`);
    process.exit(1);
  }
  const actualHash = createHash("sha256").update(readFileSync(localPath)).digest("hex");
  if (actualHash !== expectedHash) {
    console.error(`mesh SHA-256 mismatch for ${rel}: expected ${expectedHash}, got ${actualHash}`);
    process.exit(1);
  }
}

if (!existsSync(join(root, "gui-experimental", "plugin.toml"))) {
  console.error("missing gui-experimental/plugin.toml");
  process.exit(1);
}

console.log(`syntax ok: ${files.length} files (${tsFiles.length} ts, ${distFiles.length} dist js, ${meshFiles.length} mesh js, ${guiFiles.length} gui js) · mesh manifest ok (${manifestEntries.length} files, rev ${manifest.bridgeRevision})`);
process.exit(0);

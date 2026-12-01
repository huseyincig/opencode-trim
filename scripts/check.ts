// Cross-platform syntax check across TypeScript sources, compiled dist/ modules, and canonical vendored mesh/ integrity. Exits non-zero on first failure.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root: string = join(dirname(fileURLToPath(import.meta.url)), "..");
const list = (dir: string, ext: string): string[] =>
  existsSync(join(root, dir))
    ? readdirSync(join(root, dir))
        .filter((f: string) => f.endsWith(ext))
        .sort()
        .map((f: string) => join(dir, f))
    : [];
const tsFiles: string[] = ["index.ts", ...list("src", ".ts"), ...list(join("src", "families"), ".ts")];
const distFiles: string[] = [...list("dist", ".js"), ...list(join("dist", "families"), ".js")];
const meshFiles: string[] = list("mesh", ".js");
const files: string[] = [...tsFiles, ...distFiles, ...meshFiles];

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
if (manifest.protocol !== "hi-mesh" || manifest.wireMajor !== 2 || !manifest.files || typeof manifest.files !== "object") {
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

console.log(`syntax ok: ${files.length} files (${tsFiles.length} ts, ${distFiles.length} dist js, ${meshFiles.length} mesh js) · mesh manifest ok (${manifestEntries.length} files, rev ${manifest.bridgeRevision})`);
process.exit(0);

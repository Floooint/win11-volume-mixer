// 生成 src/assets/THIRD_PARTY_LICENSES.txt：打包进程序的第三方项目的许可原文。
// 来源：前端生产依赖（pnpm licenses）、Rust 正常依赖（cargo metadata）、直接放进仓库的代码与字体。
// `pnpm build` 会先运行本脚本；也可单独运行 `pnpm licenses`。
import { execSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const LICENSE_FILE = /^(licen[sc]e|copying|notice|unlicense|ofl)([-_.].*)?$/i;

/** 读取目录下的许可文件，多个时依次拼接。 */
function licenseTexts(dir) {
  return readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f))
    .sort()
    .map((f) => readFileSync(join(dir, f), "utf8").replace(/\r\n/g, "\n").trim());
}

/** @type {{ name: string; license: string; texts: string[] }[]} */
const entries = [];

// 前端生产依赖
const npm = JSON.parse(execSync("pnpm licenses list --prod --json", { cwd: root, encoding: "utf8" }));
for (const pkgs of Object.values(npm)) {
  for (const p of pkgs) {
    entries.push({ name: `${p.name} ${p.versions.join(", ")}`, license: p.license, texts: licenseTexts(p.paths[0]) });
  }
}

// Rust 依赖：从本程序出发，只沿正常依赖走（构建、开发依赖不进安装包）。
const meta = JSON.parse(
  execSync("cargo metadata --format-version 1 --filter-platform x86_64-pc-windows-msvc", {
    cwd: join(root, "src-tauri"),
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  }),
);
const packages = new Map(meta.packages.map((p) => [p.id, p]));
const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
const seen = new Set();
const queue = [meta.resolve.root];
while (queue.length) {
  for (const dep of nodes.get(queue.shift()).deps) {
    if (seen.has(dep.pkg) || !dep.dep_kinds.some((k) => k.kind === null)) continue;
    seen.add(dep.pkg);
    queue.push(dep.pkg);
  }
}
for (const id of seen) {
  const p = packages.get(id);
  entries.push({ name: `${p.name} ${p.version}`, license: p.license ?? "", texts: licenseTexts(dirname(p.manifest_path)) });
}

// 直接放进仓库的代码与字体
entries.push(
  { name: "Animate UI", license: "MIT + Commons Clause", texts: licenseTexts(join(root, "src/components/animate-ui")) },
  { name: "Allo (font)", license: "OFL-1.1", texts: licenseTexts(join(root, "src/assets/fonts")) },
);

// 许可原文完全相同的项目合并成一段。
const groups = new Map();
for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
  const text = e.texts.length ? e.texts.join("\n\n") : `License: ${e.license} (no license file in package)`;
  if (!groups.has(text)) groups.set(text, []);
  groups.get(text).push(e.name);
}

const rule = "=".repeat(72);
const out = [
  "This program includes the following third-party software.",
  "",
  ...[...groups].flatMap(([text, names]) => [rule, ...names, rule, "", text, ""]),
].join("\n");
writeFileSync(join(root, "src/assets/THIRD_PARTY_LICENSES.txt"), out);
console.log(`licenses: ${entries.length} packages, ${groups.size} texts, ${(out.length / 1024).toFixed(0)} KB`);

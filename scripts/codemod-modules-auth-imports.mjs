/**
 * One-shot codemod: rewrite modules/auth shim imports to @modules/auth/*.
 * Run: node scripts/codemod-modules-auth-imports.mjs
 */
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();

/** @type {Record<string, string>} exact module specifier → replacement */
const EXACT = {
  "@/lib/onboarding-invite-access-status":
    "@modules/auth/onboarding-invite-access-status",
  "@/lib/onboarding-invite-ticket": "@modules/auth/onboarding-invite-ticket",
  "@/lib/onboarding": "@modules/auth/onboarding",
  "@/lib/auth-callback-debug": "@modules/auth/auth-callback-debug",
};

const SKIP_DIR = new Set([
  "node_modules",
  ".next",
  "out",
  "build",
  "archive",
  ".git",
]);

/** Physical shim files we will delete — skip rewriting them. */
const SHIM_FILES = new Set(
  [
    path.join(root, "src", "lib", "onboarding.ts"),
    path.join(root, "src", "lib", "onboarding-invite-ticket.ts"),
    path.join(root, "src", "lib", "onboarding-invite-access-status.ts"),
    path.join(root, "src", "lib", "auth-callback-debug.ts"),
    path.join(root, "src", "lib", "auth-callback-debug.test.ts"),
  ].map((p) => path.normalize(p))
);

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIR.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(ent.name)) out.push(full);
  }
  return out;
}

const exactSorted = Object.keys(EXACT).sort((a, b) => b.length - a.length);

function rewriteContent(src) {
  let next = src;
  let hits = 0;
  for (const from of exactSorted) {
    const to = EXACT[from];
    const re = new RegExp(
      `(from\\s+|import\\s*\\(\\s*|export\\s+\\*\\s+from\\s+)(['"])${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\2`,
      "g"
    );
    next = next.replace(re, (m, prefix, quote) => {
      hits += 1;
      return `${prefix}${quote}${to}${quote}`;
    });
  }
  return { next, hits };
}

const files = walk(root);
let changedFiles = 0;
let totalHits = 0;

for (const file of files) {
  if (SHIM_FILES.has(path.normalize(file))) continue;
  const src = fs.readFileSync(file, "utf8");
  const { next, hits } = rewriteContent(src);
  if (hits > 0 && next !== src) {
    fs.writeFileSync(file, next);
    changedFiles += 1;
    totalHits += hits;
    console.log(`${path.relative(root, file)} (${hits})`);
  }
}

console.log(`\nDone: ${changedFiles} files, ${totalHits} import rewrites`);

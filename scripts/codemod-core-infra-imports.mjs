/**
 * One-shot codemod: rewrite imports of core/infra shims to @core/* / @infra/*.
 * Run: node scripts/codemod-core-infra-imports.mjs
 */
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();

/** @type {Record<string, string>} exact module specifier → replacement */
const EXACT = {
  "@/lib/constants": "@core/constants",
  "@/lib/final-outcome": "@core/final-outcome",
  "@/lib/landing-data": "@core/landing-data",
  "@/lib/logic-engine": "@core/logic-engine",
  "@/lib/perf-debug": "@core/perf-debug",
  "@/lib/question-answer-display": "@core/question-answer-display",
  "@/lib/question-type-utils": "@core/question-type-utils",
  "@/lib/risk-calculator": "@core/risk-calculator",
  "@/lib/session-context": "@core/session-context",
  "@/lib/session-search": "@core/session-search",
  "@/lib/table-query": "@core/table-query",
  "@/lib/tool-access-notify": "@core/rbac/tool-access-notify",
  "@/lib/tool-auth": "@core/rbac/tool-auth",
  "@/lib/tool-impersonation": "@core/rbac/tool-impersonation",
  "@/lib/tool-impersonation-shared": "@core/rbac/tool-impersonation-shared",
  "@/lib/tool-paths": "@core/rbac/tool-paths",
  "@/lib/tool-role-access": "@core/rbac/tool-role-access",
  "@/lib/user-uploads-client": "@core/user-uploads-client",
  "@/lib/utils": "@core/utils",
  "@/lib/year-values": "@core/year-values",
  "@/lib/resend-api": "@infra/email/resend-api",
  "@/lib/resolve-auth-user-by-email": "@infra/auth/resolve-auth-user-by-email",
  "@/lib/site-url-for-auth": "@infra/auth/site-url-for-auth",
  "@/types/supabase": "@core/types/supabase",
  "@/types/session": "@core/types/session",
  "@/types/questions": "@core/types/questions",
  "@/types/fsc": "@core/types/fsc",
  "@/types/fsc-storage": "@core/types/fsc-storage",
  "@/types/boscolog": "@core/types/boscolog",
  "@/utils/supabase/client": "@infra/supabase/client",
  "@/utils/supabase/server": "@infra/supabase/server",
  "@/utils/supabase/admin": "@infra/supabase/admin",
  "@/utils/supabase/proxy": "@infra/supabase/proxy",
  "@/utils/supabase": "@infra/supabase",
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
    ...Object.keys(EXACT)
      .filter((k) => k.startsWith("@/lib/"))
      .map((k) => path.normalize(path.join(root, "src", "lib", k.slice("@/lib/".length) + ".ts"))),
    ...Object.keys(EXACT)
      .filter((k) => k.startsWith("@/lib/"))
      .map((k) =>
        path.normalize(path.join(root, "src", "lib", k.slice("@/lib/".length) + ".test.ts"))
      ),
    path.normalize(path.join(root, "src", "types", "supabase.ts")),
    path.normalize(path.join(root, "src", "types", "session.ts")),
    path.normalize(path.join(root, "src", "types", "questions.ts")),
    path.normalize(path.join(root, "src", "types", "fsc.ts")),
    path.normalize(path.join(root, "src", "types", "fsc-storage.ts")),
    path.normalize(path.join(root, "src", "types", "boscolog.ts")),
    path.normalize(path.join(root, "src", "utils", "supabase", "client.ts")),
    path.normalize(path.join(root, "src", "utils", "supabase", "server.ts")),
    path.normalize(path.join(root, "src", "utils", "supabase", "admin.ts")),
    path.normalize(path.join(root, "src", "utils", "supabase", "proxy.ts")),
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

import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

/** Legacy `@/lib/*` shims that re-exported core/infra — use `@core` / `@infra` instead. */
const CORE_INFRA_LIB_SHIMS = [
  "@/lib/constants",
  "@/lib/final-outcome",
  "@/lib/landing-data",
  "@/lib/logic-engine",
  "@/lib/perf-debug",
  "@/lib/question-answer-display",
  "@/lib/question-type-utils",
  "@/lib/risk-calculator",
  "@/lib/session-context",
  "@/lib/session-search",
  "@/lib/table-query",
  "@/lib/tool-access-notify",
  "@/lib/tool-auth",
  "@/lib/tool-impersonation",
  "@/lib/tool-impersonation-shared",
  "@/lib/tool-paths",
  "@/lib/tool-role-access",
  "@/lib/user-uploads-client",
  "@/lib/utils",
  "@/lib/year-values",
  "@/lib/resend-api",
  "@/lib/resolve-auth-user-by-email",
  "@/lib/site-url-for-auth",
];

/** Legacy `@/lib/*` shims that re-exported modules/auth — use `@modules/auth/*`. */
const AUTH_MODULE_LIB_SHIMS = [
  "@/lib/onboarding",
  "@/lib/onboarding-invite-ticket",
  "@/lib/onboarding-invite-access-status",
  "@/lib/auth-callback-debug",
];

/** Legacy `@/lib/*` shims that re-exported modules/documents — use `@modules/documents/*`. */
const DOCUMENTS_MODULE_LIB_SHIMS = [
  "@/lib/documents-cache",
  "@/lib/documents-download",
  "@/lib/documents-upload",
  "@/lib/documents-upload-client",
];

const preferCoreInfraMessage =
  "Import from @core/* or @infra/* instead of legacy core/infra shims.";

const preferModulesAuthMessage =
  "Import from @modules/auth/* instead of legacy modules/auth shims.";

const preferModulesDocumentsMessage =
  "Import from @modules/documents/* instead of legacy modules/documents shims.";

const noModulesFromPlatformMessage =
  "core/ and infra/ must not import modules (or module shims).";

const restrictedLegacyShimPaths = [
  ...CORE_INFRA_LIB_SHIMS.map((name) => ({
    name,
    message: preferCoreInfraMessage,
  })),
  ...AUTH_MODULE_LIB_SHIMS.map((name) => ({
    name,
    message: preferModulesAuthMessage,
  })),
  ...DOCUMENTS_MODULE_LIB_SHIMS.map((name) => ({
    name,
    message: preferModulesDocumentsMessage,
  })),
];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
  {
    files: ["**/*.{js,jsx,ts,tsx,mjs,cjs}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: restrictedLegacyShimPaths,
          patterns: [
            {
              group: ["@/types/*"],
              message: "Import from @core/types/* instead of @/types/*.",
            },
            {
              group: ["@/utils/supabase", "@/utils/supabase/*"],
              message: "Import from @infra/supabase/* instead of @/utils/supabase.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["core/**/*.{js,jsx,ts,tsx}", "infra/**/*.{js,jsx,ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: restrictedLegacyShimPaths,
          patterns: [
            {
              group: [
                "@modules",
                "@modules/*",
                "modules",
                "modules/*",
                "@/lib/fsc",
                "@/lib/fsc/*",
                "@/lib/boscolog",
                "@/lib/boscolog/*",
                "@/lib/onboarding",
                "@/lib/onboarding-*",
                "@/lib/eudr-*",
                "@/lib/timber-*",
                "@/lib/documents*",
                "@/lib/auth-*",
                "@/features/*",
              ],
              message: noModulesFromPlatformMessage,
            },
            {
              group: ["@/types/*"],
              message: "Import from @core/types/* instead of @/types/*.",
            },
            {
              group: ["@/utils/supabase", "@/utils/supabase/*"],
              message: "Import from @infra/supabase/* instead of @/utils/supabase.",
            },
          ],
        },
      ],
    },
  },
]);

export default eslintConfig;

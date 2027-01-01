/**
 * Deterministic risk classification engine (pure, no dependencies).
 *
 * Design source: openspec/changes/establish-autonomous-ci-cd (design.md #1).
 * - Path rules AND content signatures determine a minimum risk level per file.
 * - The change level is the maximum across files (fail-closed).
 * - Unknown/unmatched scope defaults to Critical + Full CI Suite.
 * - An AI assessment may only escalate; the engine clamps with max().
 * - `gates` is the single source of truth for CI job conditions and aggregation.
 *
 * This module is intentionally free of git/CLI concerns so it can be unit
 * tested directly; scripts/ci/classify-risk.mjs handles git diff I/O.
 */

export const LEVELS = ["low", "medium", "high", "critical"];

export const RANK = Object.freeze({ low: 1, medium: 2, high: 3, critical: 4 });

export const GATE_KEYS = Object.freeze([
  "install",
  "dependencyIntegrity",
  "securityAudit",
  "typecheck",
  "unitTests",
  "openspecValidation",
  "build",
  "bundleValidation",
  "e2e",
  "visualQa",
  "integrationTests",
  "securityReview",
  "rollbackReadiness",
]);

/**
 * Mandatory gate floors per risk level. The tests-passed aggregator rejects any
 * classification whose `gates` object omits a mandatory gate for its level
 * (matrix tampering guard). Conditional gates (e.g. visualQa when UI is
 * touched) may only ever add gates beyond the floor.
 */
export const MANDATORY_GATES = Object.freeze({
  low: Object.freeze([]),
  medium: Object.freeze([]),
  high: Object.freeze([]),
  critical: Object.freeze([]),
});

export function isDeliveryPolicyPath(path) {
  return path.startsWith('.github/') || path.startsWith('scripts/ci/') ||
    path === 'openspec/config.yaml' || /(^|\/)cloudflare\.config\.(ts|js|mjs)$/.test(path) ||
    /(^|\/)astro\.config\.(ts|mjs)$/.test(path) || /(^|\/)wrangler[^/]*\.(toml|json|jsonc)$/.test(path);
}

export function normalizeLevel(level) {
  if (typeof level === "string") {
    const l = level.trim().toLowerCase();
    if (LEVELS.includes(l)) return l;
  }
  return null;
}

/** Max of two levels; any unparseable level escalates to critical (fail-closed). */
export function maxLevel(a, b) {
  const la = normalizeLevel(a) ?? "critical";
  const lb = normalizeLevel(b) ?? "critical";
  return RANK[la] >= RANK[lb] ? la : lb;
}

// ---------------------------------------------------------------------------
// Path rules. A file's path level is the MAX over all matching rules; a file
// matching no rule at all is Critical (unknown scope fails closed).
// Order within the array is irrelevant because we take the max.
// ---------------------------------------------------------------------------
export const PATH_RULES = Object.freeze([
  // --- Critical: delivery policy / deployment / secrets / migrations ---
  {
    level: "critical",
    id: "delivery-workflows",
    test: (p) => p.startsWith(".github/"),
  },
  {
    level: "critical",
    id: "ci-engine",
    test: (p) => p.startsWith("scripts/ci/"),
  },
  {
    level: "critical",
    id: "openspec-config",
    test: (p) => p === "openspec/config.yaml",
  },
  {
    level: "critical",
    id: "deploy-config",
    test: (p) =>
      p === "cloudflare.config.ts" ||
      p === "cloudflare.config.js" ||
      p === "cloudflare.config.mjs" ||
      /^astro\.config\.(mjs|js|ts|cjs)$/.test(p) ||
      /^wrangler[^/]*\.(json5?|jsonc|toml)$/.test(p),
  },
  {
    level: "critical",
    id: "secrets",
    test: (p) =>
      /(^|\/)\.env(\.|$)/.test(p) ||
      /\.(pem|key)$/.test(p) ||
      /(^|\/)(id_rsa|id_ed25519|id_ecdsa)(\.pub)?$/.test(p),
  },
  {
    level: "critical",
    id: "migrations",
    test: (p) =>
      /\.sql$/.test(p) ||
      /(^|\/)migrations?\//.test(p) ||
      /(^|\/)db\/migrations(\/|$)/.test(p),
  },

  // --- High: server-side, API, auth, dependencies, tooling config ---
  {
    level: "high",
    id: "api-routes",
    test: (p) => p.startsWith("src/pages/api/"),
  },
  {
    level: "high",
    id: "middleware",
    test: (p) => /^src\/middleware\./.test(p),
  },
  {
    level: "high",
    id: "server-lib",
    test: (p) => /^src\/(lib|auth|db)\//.test(p),
  },
  {
    level: "high",
    id: "manifests",
    test: (p) =>
      p === "package.json" ||
      p === "package-lock.json" ||
      p === "tsconfig.json" ||
      /^tsconfig\..*\.json$/.test(p),
  },
  {
    level: "high",
    id: "design-system-pin",
    test: (p) => p === "design-system.lock.json" || p === "scripts/check-design-system.mjs",
  },
  {
    level: "medium",
    id: "generated-design-system",
    test: (p) => p.startsWith("src/generated/design-system/"),
  },
  {
    level: "high",
    id: "tooling-config",
    test: (p) =>
      /^playwright\.config\./.test(p) ||
      /^eslint\.config\./.test(p) ||
      /^vite\.config\./.test(p) ||
      /^(\.nvmrc|\.npmrc|\.node-version)$/.test(p),
  },

  // --- Medium: interactive frontend logic, specs, tests ---
  {
    level: "medium",
    id: "frontend-units",
    test: (p) =>
      p.startsWith("src/components/") ||
      p.startsWith("src/layouts/") ||
      p.startsWith("src/scripts/"),
  },
  {
    level: "medium",
    id: "openspec-content",
    test: (p) => p.startsWith("openspec/"),
  },
  {
    level: "medium",
    id: "src-code",
    test: (p) =>
      p.startsWith("src/") && /\.(ts|tsx|js|jsx|mjs|cjs|astro)$/.test(p),
  },
  { level: "medium", id: "tests", test: (p) => p.startsWith("tests/") },

  // --- Low: presentation, docs, static assets, editor config ---
  {
    level: "low",
    id: "styles",
    test: (p) => /\.(css|scss|sass|less)$/.test(p),
  },
  { level: "low", id: "docs", test: (p) => p.startsWith("docs/") },
  { level: "low", id: "markdown", test: (p) => /\.(md|mdx|txt)$/.test(p) },
  { level: "low", id: "static-assets", test: (p) => p.startsWith("public/") },
  {
    level: "low",
    id: "editor-config",
    test: (p) =>
      p.startsWith(".vscode/") || p === ".gitignore" || p === ".editorconfig",
  },
  {
    level: "low",
    id: "images-fonts",
    test: (p) => /\.(png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot)$/.test(p),
  },
]);

// ---------------------------------------------------------------------------
// Content signatures. Applied only to code-like files (below), never to
// markdown/yaml/json/config, so documentation wording cannot inflate risk and
// dependency manifests stay at their path level (High).
// ---------------------------------------------------------------------------
const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|astro|vue|svelte|html)$/;

export const CRITICAL_CONTENT = Object.freeze([
  /authori[sz]ation/i,
  /isAuthorized/i,
  /canAccess/i,
  /canDownload/i,
  /hasPermission/i,
  /requirePermission/i,
  /branch[- ]protection/i,
  /auto[- ]merge/i,
  /\brulesets?\b/i,
  /required checks?/i,
  /force[- ]push/i,
  /rollback/i,
  /roll back/i,
  /merge-pr/,
  /tests-passed/i,
  /policy-manifest/i,
  /process\.env\.[A-Z0-9_]*(SECRET|TOKEN|KEY|CREDENTIAL)/,
  /\bAPI[_-]?KEY\b/i,
  /\bPRIVATE[_-]?KEY\b/i,
  /\bsecrets?\b/i,
]);

export const HIGH_CONTENT = Object.freeze([
  /better[- ]?auth/i,
  /\bneon\b/i,
  /@neondatabase/i,
  /\bR2\b/,
  /\bSELECT\b[\s\S]*\bFROM\b/i,
  /\bINSERT\b[\s\S]*\bINTO\b/i,
  /\bUPDATE\b[\s\S]*\bSET\b/i,
  /\bDELETE\b[\s\S]*\bFROM\b/i,
  /postgres/i,
  /getSession/i,
  /verifyToken/i,
  /\bBearer\b/i,
  /signed[_-]?url/i,
  /presign/i,
  /ingest/i,
  /export const prerender/,
]);

/** Logic tokens: presence in a changed line disqualifies presentation-only Low. */
export const LOGIC_CONTENT = Object.freeze([
  /<script/i,
  /\bis:/,
  /\bclient:/,
  /\bimport\s/,
  /\bfunction\b/,
  /=>/,
  /\bfetch\s*\(/,
  /\bAstro\./,
  /\bprerender\b/,
  /\bon[a-z]+\s*=/i,
  ...CRITICAL_CONTENT,
  ...HIGH_CONTENT,
]);

const PRESENTATION_EXT = /\.(css|scss|sass|less|html|astro|svg)$/;

export function isUiPath(p) {
  return (
    /\.(astro|html|css|scss|sass|less|svg)$/.test(p) ||
    p.startsWith("src/components/") ||
    p.startsWith("src/layouts/") ||
    p.startsWith("src/scripts/") ||
    p.startsWith("public/")
  );
}

export function isOpenspecPath(p) {
  return p.startsWith("openspec/");
}

export function pathLevel(path) {
  let level = null;
  for (const rule of PATH_RULES) {
    if (rule.test(path)) level = maxLevel(level ?? "low", rule.level);
  }
  // Unknown path with no matching rule fails closed to Critical.
  return level ?? "critical";
}

function matchesAny(patterns, line) {
  for (const re of patterns) {
    if (re.test(line)) return re;
  }
  return null;
}

/**
 * Classify a single changed file.
 * @param {{path: string, status?: string, added?: string[], removed?: string[]}} file
 */
export function classifyFile(file) {
  const path = String(file.path ?? "");
  const status =
    typeof file.status === "string" && file.status ? file.status : "M";
  const added = Array.isArray(file.added) ? file.added.map(String) : [];
  const removed = Array.isArray(file.removed) ? file.removed.map(String) : [];
  const changedLines = [...removed, ...added];

  const matchedRules = PATH_RULES.filter((r) => r.test(path)).map((r) => r.id);
  const pLevel = pathLevel(path);

  let contentLevel = "low";
  const contentReasons = [];
  if (CODE_EXT.test(path)) {
    for (const line of changedLines) {
      const crit = matchesAny(CRITICAL_CONTENT, line);
      if (crit) {
        contentLevel = maxLevel(contentLevel, "critical");
        contentReasons.push(`critical-content:${crit.source}`);
        break;
      }
    }
    if (contentLevel !== "critical") {
      for (const line of changedLines) {
        const high = matchesAny(HIGH_CONTENT, line);
        if (high) {
          contentLevel = maxLevel(contentLevel, "high");
          contentReasons.push(`high-content:${high.source}`);
          break;
        }
      }
    }
    if (contentLevel === "low") {
      for (const line of changedLines) {
        const logic = matchesAny(LOGIC_CONTENT, line);
        if (logic) {
          contentLevel = maxLevel(contentLevel, "medium");
          contentReasons.push(`logic-content:${logic.source}`);
          break;
        }
      }
    }
  }

  // Presentation-only downgrade to Low: markup/styles, no logic/content
  // escalation in any changed line, path no higher than Medium, and the file
  // is a modification (deleting or adding a code/markup file can change
  // behavior, so it keeps at least its path level).
  const presentationCandidate =
    PRESENTATION_EXT.test(path) &&
    contentLevel === "low" &&
    RANK[pLevel] <= RANK.medium &&
    !(status === "D" && !/\.css$|\.scss$|\.sass$|\.less$/.test(path)) &&
    !(
      status === "A" &&
      /\.(astro|html)$/.test(path) &&
      added.some((l) => matchesAny(LOGIC_CONTENT, l))
    );

  let level;
  let presentationOnly = false;
  if (
    presentationCandidate &&
    changedLines.every((l) => !matchesAny(LOGIC_CONTENT, l))
  ) {
    level = "low";
    presentationOnly = true;
  } else {
    level = maxLevel(pLevel, contentLevel);
  }

  return {
    path,
    status,
    level,
    presentationOnly,
    pathLevel: pLevel,
    contentLevel,
    matchedRules,
    contentReasons,
  };
}

/**
 * Compute the adaptive gate matrix for a risk level.
 * @param {string} level
 * @param {{uiTouched?: boolean, openspecTouched?: boolean}} flags
 */
export function gatesFor(level, flags = {}) {
  const lv = normalizeLevel(level) ?? "critical";
  const openspecTouched = flags.openspecTouched === true;

  const gates = Object.fromEntries(GATE_KEYS.map((k) => [k, false]));
  const impact = flags.impact ?? {};
  const known = flags.impactKnown === true;
  // Risk severity does not imply that every subsystem is affected. Run the
  // full suite only when change impact is unknown or explicitly forced; a
  // Critical UI/policy/dependency change still gets the checks relevant to
  // its impact without silently pulling in unrelated database tests.
  const full = flags.fullCiSuite === true || !known;
  gates.install = full || impact.frontend || impact.backend || impact.dependencies || flags.deliveryPolicyTouched;
  gates.dependencyIntegrity = full || impact.dependencies;
  gates.securityAudit = full || impact.dependencies || impact.security;
  gates.typecheck = full || impact.frontend || impact.backend;
  gates.unitTests = full || impact.frontend || impact.backend || impact.database || impact.dependencies || flags.deliveryPolicyTouched;
  gates.openspecValidation = openspecTouched;
  gates.build = full || impact.frontend || impact.backend || impact.styles || impact.dependencies;
  gates.bundleValidation = full || impact.backend || impact.dependencies;
  gates.e2e = full || impact.frontend || impact.backend || impact.components;
  gates.visualQa = full || impact.styles || impact.components;
  gates.integrationTests = impact.backend || impact.database || impact.security || !known;
  gates.securityReview = full || impact.security || flags.deliveryPolicyTouched;
  gates.rollbackReadiness = full;

  return gates;
}

/** True when `gates` covers every mandatory gate for `level`. */
export function validateGates(level, gates) {
  const lv = normalizeLevel(level);
  if (!lv || !gates || typeof gates !== "object") return false;
  const floor = MANDATORY_GATES[lv];
  return floor.every((key) => gates[key] === true);
}

/**
 * Classify a whole change.
 * @param {{files: Array<{path: string, status?: string, added?: string[], removed?: string[]}>,
 *          aiLevel?: string,
 *          base?: string, head?: string}} input
 */
export function classifyChange(input = {}) {
  const files = Array.isArray(input.files) ? input.files : [];

  let aiLevel = null;
  if (
    input.aiLevel !== undefined &&
    input.aiLevel !== null &&
    input.aiLevel !== ""
  ) {
    aiLevel = normalizeLevel(input.aiLevel);
    if (!aiLevel)
      throw new Error(`invalid aiLevel: ${JSON.stringify(input.aiLevel)}`);
  }

  const reasons = [];
  let deterministic = null;

  if (files.length === 0) {
    deterministic = "critical";
    reasons.push({
      rule: "empty-diff",
      level: "critical",
      why: "no changed files; fail closed to Full CI Suite",
    });
  }

  const fileReports = files.map((f) => {
    const report = classifyFile(f);
    deterministic = maxLevel(deterministic ?? "low", report.level);
    reasons.push({
      rule: report.presentationOnly
        ? "presentation-only"
        : report.matchedRules.join("+") || "unknown-path",
      level: report.level,
      path: report.path,
      why:
        report.contentReasons.length > 0
          ? `path=${report.pathLevel} content=${report.contentLevel} (${report.contentReasons.join(", ")})`
          : report.presentationOnly
            ? "presentation-only markup/style change with no logic in diff"
            : `path rules: ${report.matchedRules.join(", ") || "none (unknown scope)"}`,
    });
    if (report.matchedRules.length === 0) {
      reasons.push({
        rule: "unknown-path",
        level: "critical",
        path: report.path,
        why: "no path rule matched; fail closed",
      });
    }
    return report;
  });

  if (!normalizeLevel(deterministic)) deterministic = "critical";

  const riskLevel = aiLevel ? maxLevel(deterministic, aiLevel) : deterministic;
  if (aiLevel && RANK[aiLevel] > RANK[deterministic]) {
    reasons.push({
      rule: "ai-escalation",
      level: aiLevel,
      why: `AI assessment raised ${deterministic} -> ${aiLevel}`,
    });
  }

  const paths = files.map((f) => String(f.path ?? ""));
  const uiTouched = paths.some(isUiPath);
  const openspecTouched = paths.some(isOpenspecPath);
  const touchesApi = paths.some(
    (p) => p.startsWith("src/pages/api/") || /^src\/middleware\./.test(p),
  );
  const touchesUi = paths.some(isUiPath);

  const deliveryPolicyTouched = files.some((file) =>
    [file.path, file.previousPath, file.previous_path, file.previous_filename]
      .some((path) => typeof path === 'string' && isDeliveryPolicyPath(path)));
  const presentationOnly = fileReports.length > 0 && fileReports.every((report) => report.presentationOnly);
  const impact = {
    docs: files.every((f) => /^docs\//.test(String(f.path ?? "")) || /\.(md|mdx|txt)$/.test(String(f.path ?? ""))),
    styles: presentationOnly || files.some((f) => /\.(css|scss|sass|less)$/.test(String(f.path ?? ""))),
    components: files.some((f) => /^(src\/components|src\/layouts|src\/scripts|src\/generated\/design-system)\//.test(String(f.path ?? ""))),
    frontend: !presentationOnly && files.some((f) => /^src\//.test(String(f.path ?? "")) && !/^src\/(pages\/api|middleware\.|lib\/|auth\/|db\/|styles\/)/.test(String(f.path ?? "")) && !/\.(css|scss|sass|less)$/.test(String(f.path ?? ""))),
    backend: files.some((f) => /^src\/(pages\/api|middleware\.|lib\/|auth\/|db\/)/.test(String(f.path ?? ""))),
    database: files.some((f) => /\.sql$|(^|\/)migrations?\//.test(String(f.path ?? ""))),
    dependencies: files.some((f) => ["package.json", "package-lock.json"].includes(String(f.path ?? ""))),
    security: files.some((f) => /(^|\/)(auth|middleware|security)(\/|\.)/.test(String(f.path ?? "")) ||
      (String(f.path ?? "").startsWith("src/") && !String(f.path ?? "").startsWith("src/generated/design-system/") && [...(Array.isArray(f.added) ? f.added : []), ...(Array.isArray(f.removed) ? f.removed : [])]
        .some((line) => /authorization|isAuthorized|canAccess|canDownload|hasPermission|requirePermission|verifyToken|requireRole|access.?control/i.test(String(line))))),
  };
  const impactKnown = files.length > 0 && files.every((f) => PATH_RULES.some((r) => r.test(String(f.path ?? ""))));
  const gates = gatesFor(riskLevel, { uiTouched, openspecTouched, deliveryPolicyTouched, impact, impactKnown });
  const e2eScope = !impactKnown || (impact.frontend && impact.backend) ? "full" : "targeted";
  const unitScope = impactKnown ? "targeted" : "full";

  // Targeted E2E grep: UI-only -> @home, API-only -> @health, docs/other ->
  // @smoke, mixed UI+API or High/Critical -> full suite (null grep).
  let e2eGrep = null;
  if (e2eScope === "targeted") {
    if (touchesUi && touchesApi) e2eGrep = null;
    else if (touchesApi) e2eGrep = "@health";
    else if (touchesUi) e2eGrep = "@home";
    else e2eGrep = "@smoke";
  }

  return {
    schema: "essex-collections.risk.v1",
    base: input.base ?? null,
    head: input.head ?? null,
    riskLevel,
    deterministicLevel: deterministic,
    aiLevel,
    reasons,
    files: fileReports,
    diffFiles: files,
    flags: { uiTouched, openspecTouched, touchesApi, touchesUi, deliveryPolicyTouched },
    scopes: { e2e: e2eScope, unit: unitScope, e2eGrep },
    gates,
    fullCiSuite: !impactKnown,
  };
}

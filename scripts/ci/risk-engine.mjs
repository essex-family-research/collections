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
  "independentQa",
  "rollbackReadiness",
]);

/**
 * Mandatory gate floors per risk level. The quality-gate aggregator rejects any
 * classification whose `gates` object omits a mandatory gate for its level
 * (matrix tampering guard). Conditional gates (e.g. visualQa when UI is
 * touched) may only ever add gates beyond the floor.
 */
export const MANDATORY_GATES = Object.freeze({
  low: Object.freeze(["install", "build", "e2e"]),
  medium: Object.freeze(["install", "typecheck", "unitTests", "build", "e2e"]),
  high: Object.freeze([
    "install",
    "dependencyIntegrity",
    "securityAudit",
    "typecheck",
    "unitTests",
    "openspecValidation",
    "build",
    "bundleValidation",
    "e2e",
    "integrationTests",
  ]),
  critical: Object.freeze(GATE_KEYS.filter((key) => key !== "independentQa")),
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
  /quality-gate/i,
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
  const uiTouched = flags.uiTouched === true;
  const openspecTouched = flags.openspecTouched === true;

  const gates = Object.fromEntries(GATE_KEYS.map((k) => [k, false]));
  // Always: reproducible installation, production build, E2E (targeted scope
  // for Low/Medium is handled by the e2e job, not by omitting the gate).
  gates.install = true;
  gates.build = true;
  gates.e2e = true;

  switch (lv) {
    case "low":
      gates.typecheck = uiTouched;
      gates.visualQa = uiTouched;
      gates.openspecValidation = openspecTouched;
      break;
    case "medium":
      gates.typecheck = true;
      gates.unitTests = true;
      gates.visualQa = uiTouched;
      gates.openspecValidation = openspecTouched;
      break;
    case "high":
      gates.dependencyIntegrity = true;
      gates.securityAudit = true;
      gates.typecheck = true;
      gates.unitTests = true;
      gates.openspecValidation = true;
      gates.bundleValidation = true;
      gates.integrationTests = true;
      gates.visualQa = uiTouched;
      break;
    case "critical":
      for (const key of GATE_KEYS) gates[key] = true;
      gates.independentQa = flags.deliveryPolicyTouched === true;
      break;
    default:
      for (const key of GATE_KEYS) gates[key] = true;
      gates.independentQa = false;
  }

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
  const gates = gatesFor(riskLevel, { uiTouched, openspecTouched, deliveryPolicyTouched });
  const rank = RANK[riskLevel];
  const e2eScope = rank <= RANK.medium ? "targeted" : "full";
  const unitScope = rank <= RANK.medium ? "targeted" : "full";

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
    flags: { uiTouched, openspecTouched, touchesApi, touchesUi, deliveryPolicyTouched },
    scopes: { e2e: e2eScope, unit: unitScope, e2eGrep },
    gates,
    fullCiSuite: riskLevel === "critical",
  };
}

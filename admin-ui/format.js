// Pure presentation helpers for the management UI. No DOM access, no network
// access — every function is deterministic so the unit suite can import them
// directly from Node.

const HTML_ESCAPES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
}

/**
 * Escape one untrusted value for interpolation into an HTML string. Every
 * render path in render.js routes catalogue data through this helper —
 * schema, table, and column names come straight from the database.
 */
export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => HTML_ESCAPES[char])
}

const LABELS = {
  regular: "Regular",
  partitioned: "Partitioned",
  internal: "Internal",
  operator: "Operator",
  primary_key: "Primary key",
  unique: "Unique",
  foreign_key: "Foreign key",
  check: "Check",
  exclusion: "Exclusion",
  index: "Index",
  expression_index: "Expression index",
  partial_index: "Partial index",
  none: "None",
  stored: "Stored",
  virtual: "Virtual",
  always: "Always",
  by_default: "By default",
  no_action: "NO ACTION",
  restrict: "RESTRICT",
  cascade: "CASCADE",
  set_null: "SET NULL",
  set_default: "SET DEFAULT",
  succeeded: "Succeeded",
  failed: "Failed",
  pending: "Pending",
}

/** Human-readable label for a frozen enum value; unknown values pass through. */
export function humanize(value) {
  return Object.hasOwn(LABELS, value) ? LABELS[value] : String(value)
}

/**
 * Format an ISO-8601 timestamp as deterministic UTC text so rendered views
 * and their tests never depend on the viewer's timezone.
 */
export function formatUtcDateTime(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    return String(iso)
  }
  const pad = (n) => String(n).padStart(2, "0")
  const y = date.getUTCFullYear()
  const m = pad(date.getUTCMonth() + 1)
  const d = pad(date.getUTCDate())
  const hh = pad(date.getUTCHours())
  const mm = pad(date.getUTCMinutes())
  const ss = pad(date.getUTCSeconds())
  return `${y}-${m}-${d} ${hh}:${mm}:${ss} UTC`
}

/**
 * Render a catalogue column list. null marks an expression position in an
 * index key; those render as "expression" so an expression index is never
 * misrepresented as a plain column list.
 */
export function formatColumnList(columns) {
  if (!Array.isArray(columns) || columns.length === 0) {
    return "—"
  }
  return columns.map((name) => (name === null ? "expression" : name)).join(", ")
}

// Short human labels for the typed workflows, keyed by mutation spec id. The
// breadcrumb names the open form with these, and the history view maps the
// recorded command_type (always "schema." + a spec-like path) onto them.
const ACTION_LABELS = {
  "table.create": "Create table",
  "table.rename": "Rename table",
  "table.drop": "Drop table",
  "column.add": "Add column",
  "column.rename": "Rename column",
  "column.drop": "Drop column",
  "column.default.set": "Set default",
  "column.default.drop": "Drop default",
  "column.not_null.set": "Set not null",
  "column.nullable": "Allow null",
  "column.type.change": "Change column type",
  "index.create": "Create index",
  "index.drop": "Drop index",
  "unique.add": "Add unique constraint",
  "constraint.drop": "Drop constraint",
  "fk.add": "Add foreign key",
  "exposure.expose": "Expose table",
  "exposure.unexpose": "Unexpose table",
  "rls.enable": "Enable row security",
  "rls.disable": "Disable row security",
  "policy.create": "Add ownership policy",
  "policy.remove": "Remove ownership policy",
}

// Recorded command types whose path differs from the UI spec id.
const COMMAND_SPEC_ALIASES = {
  "column.not_null.drop": "column.nullable",
  "constraint.unique.add": "unique.add",
  "foreign_key.add": "fk.add",
}

/** Short label for a mutation spec id, or null when unknown. */
export function actionLabel(specId) {
  return Object.hasOwn(ACTION_LABELS, specId) ? ACTION_LABELS[specId] : null
}

/**
 * Human label for a recorded command type ("schema.column.add" -> "Add
 * column"), or null for a type the UI has no workflow for; callers then show
 * the raw type alone.
 */
export function commandLabel(commandType) {
  const type = String(commandType)
  if (!type.startsWith("schema.")) {
    return null
  }
  const path = type.slice("schema.".length)
  const specId = Object.hasOwn(COMMAND_SPEC_ALIASES, path)
    ? COMMAND_SPEC_ALIASES[path]
    : path
  return actionLabel(specId)
}

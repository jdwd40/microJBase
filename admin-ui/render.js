// Pure render functions for the management UI: view models in, HTML strings
// out. No DOM access — app.js owns the browser wiring — so the unit suite can
// assert the exact markup from Node. Every interpolated value passes through
// escapeHtml because catalogue data (schema/table/column names) is untrusted.

import {
  actionLabel,
  commandLabel,
  escapeHtml,
  formatColumnList,
  formatUtcDateTime,
  humanize,
} from "./format.js"
import { safeChangeTargets } from "./view-models.js"

export function renderLogin(errorMessage) {
  const error = errorMessage
    ? `<p class="form-error" role="alert">${escapeHtml(errorMessage)}</p>`
    : ""
  return `
    ${error}
    <form id="login-form">
      <div class="field">
        <label for="operator-token">Operator token</label>
        <input
          id="operator-token"
          class="input-mono"
          name="operator-token"
          type="password"
          autocomplete="off"
          spellcheck="false"
          required
        />
      </div>
      <button type="submit" class="button button-block">Sign in</button>
    </form>
  `
}

export function renderNav(active) {
  const schemasCurrent = active === "schemas" ? ' aria-current="page"' : ""
  const historyCurrent = active === "history" ? ' aria-current="page"' : ""
  return `
    <ul>
      <li><a href="#schemas" data-nav="schemas"${schemasCurrent}>Schemas</a></li>
      <li><a href="#history" data-nav="history"${historyCurrent}>History</a></li>
    </ul>
  `
}

/**
 * Breadcrumb trail for detail and form views. items: [{label, href?}]; the
 * last item is the current page. Returns "" for top-level views (the caller
 * hides the nav then).
 */
export function renderBreadcrumb(items) {
  if (!Array.isArray(items) || items.length < 2) {
    return ""
  }
  const last = items.length - 1
  const crumbs = items
    .map((item, index) => {
      const mono = item.mono ? " crumb-mono" : ""
      if (index === last) {
        return `<li><span class="crumb-current${mono}" aria-current="page">${escapeHtml(item.label)}</span></li>`
      }
      if (item.href) {
        return `<li><a class="crumb-link${mono}" href="${escapeHtml(item.href)}">${escapeHtml(item.label)}</a></li>`
      }
      return `<li><span class="crumb-text${mono}">${escapeHtml(item.label)}</span></li>`
    })
    .join("")
  return `<ol>${crumbs}</ol>`
}

/** Hash route of a table detail view. */
export function tableHref(schema, table) {
  return `#table/${encodeURIComponent(schema)}/${encodeURIComponent(table)}`
}

/** Breadcrumb items for a table detail view. */
export function tableCrumbs(schema, table) {
  return [
    { label: "Schemas", href: "#schemas" },
    { label: schema, mono: true },
    { label: table, mono: true },
  ]
}

/** Breadcrumb items for an open mutation form. */
export function mutationCrumbs(spec, ctx) {
  const label = actionLabel(spec.id) ?? spec.heading(ctx)
  if (ctx.table === undefined) {
    return [
      { label: "Schemas", href: "#schemas" },
      { label: ctx.schema, mono: true },
      { label },
    ]
  }
  return [
    { label: "Schemas", href: "#schemas" },
    { label: ctx.schema, mono: true },
    { label: ctx.table, mono: true, href: tableHref(ctx.schema, ctx.table) },
    { label },
  ]
}

export function renderLoading(heading, message) {
  return `
    <section class="panel state-panel" aria-label="${escapeHtml(heading)}">
      <span class="spinner" aria-hidden="true"></span>
      <h2>${escapeHtml(heading)}</h2>
      <p>${escapeHtml(message)}</p>
    </section>
  `
}

export function renderEmpty(heading, message) {
  return `
    <section class="panel state-panel state-empty">
      <h2>${escapeHtml(heading)}</h2>
      <p>${escapeHtml(message)}</p>
    </section>
  `
}

export function renderError(heading, message) {
  return `
    <section class="panel state-panel state-error" role="alert">
      <h2>${escapeHtml(heading)}</h2>
      <p>${escapeHtml(message)}</p>
      <button type="button" class="button" data-action="retry">Retry</button>
    </section>
  `
}

export function renderRateLimited(retryAfter) {
  const wait = retryAfter === null ? "a short while" : `${retryAfter} seconds`
  return `
    <section class="panel state-panel rate-panel" role="alert">
      <h2>Rate limit exceeded</h2>
      <p>
        The server is limiting admin requests. Retrying automatically in
        <strong class="countdown" data-retry-after>${escapeHtml(wait)}</strong>.
      </p>
    </section>
  `
}

function classificationBadge(classification) {
  if (classification === "internal") {
    return '<span class="badge badge-internal">Internal</span>'
  }
  return ""
}

const LOCK_ICON =
  '<svg class="icon" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false"><path fill="currentColor" d="M5 7V5a3 3 0 0 1 6 0v2h.5A1.5 1.5 0 0 1 13 8.5v5a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 13.5v-5A1.5 1.5 0 0 1 4.5 7H5Zm1.5 0h3V5a1.5 1.5 0 0 0-3 0v2Z"/></svg>'

function indicator(kind, state, visibleLabel, fullText, glyph = "") {
  return `<span class="ind ind-${kind} is-${state}" title="${escapeHtml(fullText)}">${glyph}<span class="ind-label" aria-hidden="true">${escapeHtml(visibleLabel)}</span><span class="visually-hidden">${escapeHtml(fullText)}</span></span>`
}

/**
 * The compact table-state strip: data API exposure, row security, and the
 * internal marker. Every indicator carries its full meaning as text (title
 * plus visually-hidden copy) and a distinct glyph shape, so state is never
 * conveyed by colour alone.
 */
export function renderStateStrip(table) {
  const exposure = table.exposed
    ? indicator(
        "api",
        "on",
        "API",
        `Exposed as ${table.alias ?? "?"}`,
        '<span class="ind-dot" aria-hidden="true"></span>',
      )
    : indicator(
        "api",
        "off",
        "API",
        "Not exposed",
        '<span class="ind-dot" aria-hidden="true"></span>',
      )
  const rlsState =
    table.rlsEnabled && table.rlsForced
      ? ["forced", "RLS forced"]
      : table.rlsEnabled
        ? ["on", "RLS on"]
        : ["off", "RLS off"]
  const rls = indicator(
    "rls",
    rlsState[0],
    "RLS",
    rlsState[1],
    '<span class="ind-dot" aria-hidden="true"></span>',
  )
  const internal =
    table.classification === "internal"
      ? indicator("internal", "on", "Internal", "Internal object", LOCK_ICON)
      : '<span class="ind ind-internal is-off" aria-hidden="true"></span>'
  return `<span class="state-strip">${exposure}${rls}${internal}</span>`
}

export function renderSchemaList(summary) {
  if (summary.schemas.length === 0) {
    return renderEmpty(
      "No schemas",
      "The snapshot reports no non-system schemas on this database.",
    )
  }
  const sections = summary.schemas.map((schema) => {
    const rows =
      schema.tables.length === 0
        ? `<tr><td colspan="4" class="empty-row">No tables in this schema.</td></tr>`
        : schema.tables
            .map((table) => {
              return `
                <tr class="row-link">
                  <td data-label="Table">
                    <button
                      type="button"
                      class="row-button"
                      data-action="open-table"
                      data-schema="${escapeHtml(table.schema)}"
                      data-table="${escapeHtml(table.name)}"
                    ><span class="name-prefix">${escapeHtml(table.schema)}.</span>${escapeHtml(table.name)}</button>
                  </td>
                  <td data-label="Kind" class="muted">${escapeHtml(humanize(table.kind))}</td>
                  <td data-label="State">${renderStateStrip(table)}</td>
                  <td data-label="Columns" class="muted num">${table.columnCount}</td>
                </tr>
              `
            })
            .join("")
    return `
      <section class="panel schema-section" aria-labelledby="schema-${escapeHtml(schema.name)}">
        <div class="panel-heading-row">
          <h2 id="schema-${escapeHtml(schema.name)}" class="schema-heading">
            <span class="mono">${escapeHtml(schema.name)}</span>
            ${classificationBadge(schema.classification)}
          </h2>
          ${schema.classification === "operator" ? renderCreateTableButton(schema.name) : ""}
        </div>
        <table class="table-list table-cards">
          <thead>
            <tr>
              <th scope="col">Table</th>
              <th scope="col" class="col-kind">Kind</th>
              <th scope="col" class="col-state">State</th>
              <th scope="col" class="num col-count">Columns</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </section>
    `
  })
  return sections.join("")
}

function metaItem(label, value, mono = false) {
  const cls = mono ? ' class="mono"' : ""
  return `<div><dt>${escapeHtml(label)}</dt><dd${cls}>${escapeHtml(value)}</dd></div>`
}

function cell(label, content, cls = "") {
  const classAttr = cls === "" ? "" : ` class="${cls}"`
  return `<td data-label="${escapeHtml(label)}"${classAttr}>${content}</td>`
}

function columnFlags(column) {
  const flags = []
  if (column.generated !== "none") {
    flags.push(
      `<span class="badge">Generated (${escapeHtml(humanize(column.generated))})</span>`,
    )
  }
  if (column.identity !== "none") {
    flags.push(
      `<span class="badge">Identity (${escapeHtml(humanize(column.identity))})</span>`,
    )
  }
  return flags.length === 0 ? '<span class="muted">—</span>' : flags.join("")
}

/**
 * Table detail, identity first: the state strip and meta, then columns,
 * constraints, and indexes, and only then the actions and the danger zone.
 */
export function renderTableDetail(table) {
  const showColumnActions =
    table.classification === "operator" && !table.exposed
  const columnRows =
    table.columns.length === 0
      ? `<tr><td colspan="${showColumnActions ? 6 : 5}" class="empty-row">This table has no reported columns.</td></tr>`
      : table.columns
          .map((column) => {
            const actions = showColumnActions
              ? cell(
                  "Actions",
                  renderColumnActions(table, column),
                  "row-actions-cell",
                )
              : ""
            return `
              <tr>
                ${cell("Name", escapeHtml(column.name), "mono strong")}
                ${cell("Type", escapeHtml(column.renderedType), "mono")}
                ${cell("Nullability", column.nullable ? "Nullable" : '<span class="muted">Not null</span>')}
                ${cell("Default", column.defaultExpression === null ? '<span class="muted">—</span>' : escapeHtml(column.defaultExpression), "mono default-expr")}
                ${cell("Generated / identity", columnFlags(column))}
                ${actions}
              </tr>
            `
          })
          .join("")

  const constraintRows =
    table.constraints.length === 0
      ? '<tr><td colspan="4" class="empty-row">No constraints reported on this table.</td></tr>'
      : table.constraints
          .map((constraint) => {
            const reference =
              constraint.references === null
                ? ""
                : `<span class="reference">References <span class="mono">${escapeHtml(
                    `${constraint.references.schema}.${constraint.references.table} (${formatColumnList(constraint.references.columns)})`,
                  )}</span> · ${escapeHtml(humanize(constraint.onUpdate))} / ${escapeHtml(humanize(constraint.onDelete))}</span>`
            return `
              <tr>
                ${cell("Name", escapeHtml(constraint.name), "mono strong")}
                ${cell("Kind", escapeHtml(humanize(constraint.classification)))}
                ${cell("Columns / reference", `<span class="mono">${escapeHtml(formatColumnList(constraint.columns))}</span> ${reference}`)}
                ${cell("Actions", renderConstraintActions(table, constraint), "row-actions-cell")}
              </tr>
            `
          })
          .join("")

  const indexRows =
    table.indexes.length === 0
      ? '<tr><td colspan="5" class="empty-row">No standalone indexes reported on this table.</td></tr>'
      : table.indexes
          .map((index) => {
            const flags = [
              index.isUnique ? "Unique" : null,
              index.isExpression ? "Expression" : null,
              index.hasPredicate ? "Partial" : null,
            ]
              .filter(Boolean)
              .join(", ")
            return `
              <tr>
                ${cell("Name", escapeHtml(index.name), "mono strong")}
                ${cell("Columns", escapeHtml(formatColumnList(index.columns)), "mono")}
                ${cell("Flags", escapeHtml(flags === "" ? "—" : flags))}
                ${cell("Classification", escapeHtml(humanize(index.classification)))}
                ${cell("Actions", renderIndexActions(table, index), "row-actions-cell")}
              </tr>
            `
          })
          .join("")

  const rowSecurity = table.rlsEnabled
    ? table.rlsForced
      ? "Enabled, forced"
      : "Enabled"
    : "Disabled"
  return `
    <section class="panel table-summary" aria-labelledby="table-summary-heading">
      <h2 id="table-summary-heading" class="visually-hidden">${escapeHtml(table.fullName)}</h2>
      <p class="summary-state">${renderStateStrip(table)}</p>
      <dl class="meta-list">
        ${metaItem("Owner", table.owner, true)}
        ${metaItem("Kind", humanize(table.kind))}
        ${metaItem("Classification", humanize(table.classification))}
        ${metaItem("Exposure", table.exposed ? `Exposed as ${table.alias ?? "?"}` : "Not exposed")}
        ${metaItem("Row security", rowSecurity)}
        ${metaItem("Columns", String(table.columns.length))}
      </dl>
    </section>
    <section class="panel" aria-labelledby="table-columns-heading">
      <h2 id="table-columns-heading">Columns</h2>
      <table class="table-list table-cards">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Type</th>
            <th scope="col">Nullability</th>
            <th scope="col">Default</th>
            <th scope="col">Generated / identity</th>
            ${showColumnActions ? '<th scope="col" class="col-actions"><span class="visually-hidden">Actions</span></th>' : ""}
          </tr>
        </thead>
        <tbody>${columnRows}</tbody>
      </table>
    </section>
    <section class="panel" aria-labelledby="table-constraints-heading">
      <h2 id="table-constraints-heading">Constraints</h2>
      <table class="table-list table-cards">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Kind</th>
            <th scope="col">Columns / reference</th>
            <th scope="col" class="col-actions"><span class="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>${constraintRows}</tbody>
      </table>
    </section>
    <section class="panel" aria-labelledby="table-indexes-heading">
      <h2 id="table-indexes-heading">Indexes</h2>
      <table class="table-list table-cards">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Columns</th>
            <th scope="col">Flags</th>
            <th scope="col">Classification</th>
            <th scope="col" class="col-actions"><span class="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>${indexRows}</tbody>
      </table>
    </section>
    ${renderTableActions(table)}
  `
}

const STATUS_STATES = new Set(["succeeded", "failed", "pending"])

function historyCommandCell(row) {
  const label = commandLabel(row.commandType)
  const primary =
    label === null
      ? `<span class="cmd-label mono">${escapeHtml(row.commandType)}</span>`
      : `<span class="cmd-label">${escapeHtml(label)}</span>`
  const type =
    label === null
      ? ""
      : `<code class="cmd-type">${escapeHtml(row.commandType)}</code>`
  return `
    ${primary}
    <span class="cmd-meta">${type}<span class="key-chip" title="${escapeHtml(row.idempotencyKey)}"><span class="visually-hidden">Idempotency key </span>${escapeHtml(row.idempotencyKey)}</span></span>
  `
}

function historyStatusCell(row) {
  const state = STATUS_STATES.has(row.status) ? row.status : "unknown"
  const error =
    row.errorCode === null
      ? ""
      : ` <span class="badge badge-error">${escapeHtml(row.errorCode)}</span>`
  return `<span class="status status-${state}"><span class="status-dot" aria-hidden="true"></span>${escapeHtml(humanize(row.status))}</span>${error}`
}

export function renderHistory(view) {
  const rows =
    view.rows.length === 0
      ? '<tr><td colspan="4" class="empty-row">No operations recorded yet.</td></tr>'
      : view.rows
          .map((row) => {
            return `
              <tr>
                <td data-label="Created" class="timestamp">${escapeHtml(formatUtcDateTime(row.createdAt))}</td>
                <td data-label="Command" class="cmd">${historyCommandCell(row)}</td>
                <td data-label="Status">${historyStatusCell(row)}</td>
                <td data-label="Finished" class="timestamp">${escapeHtml(row.finishedAt === null ? "—" : formatUtcDateTime(row.finishedAt))}</td>
              </tr>
            `
          })
          .join("")
  const from = view.rows.length === 0 ? 0 : view.offset + 1
  const to = view.rows.length === 0 ? 0 : view.offset + view.rows.length
  return `
    <section class="panel" aria-labelledby="history-panel-heading">
      <h2 id="history-panel-heading" class="visually-hidden">Operation history</h2>
      <table class="table-list table-cards history-table">
        <thead>
          <tr>
            <th scope="col">Created</th>
            <th scope="col">Command</th>
            <th scope="col">Status</th>
            <th scope="col">Finished</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="pagination">
        <button type="button" class="button button-secondary" data-action="history-prev"${view.hasPrevious ? "" : " disabled"}>Previous</button>
        <span class="num muted">Showing ${from}&ndash;${to}</span>
        <button type="button" class="button button-secondary" data-action="history-next"${view.hasNext ? "" : " disabled"}>Next</button>
      </div>
    </section>
  `
}

// ---------------------------------------------------------------------------
// Mutation UI (I2): action buttons on the overview and table detail, and the
// generic typed form renderer driven by the specs in view-models.js.
// ---------------------------------------------------------------------------

function mutationButton(
  spec,
  label,
  ctx,
  extraAttrs = "",
  className = "button button-secondary",
) {
  const parts = [
    `data-action="mutation-open"`,
    `data-spec="${escapeHtml(spec)}"`,
    `data-schema="${escapeHtml(ctx.schema)}"`,
  ]
  if (ctx.table !== undefined) {
    parts.push(`data-table="${escapeHtml(ctx.table)}"`)
  }
  if (ctx.column !== undefined) {
    parts.push(`data-column="${escapeHtml(ctx.column)}"`)
  }
  if (ctx.name !== undefined) {
    parts.push(`data-name="${escapeHtml(ctx.name)}"`)
  }
  return `<button type="button" class="${className}" ${parts.join(" ")}${extraAttrs}>${escapeHtml(label)}</button>`
}

const DANGEROUS = ' data-dangerous="true"'

/**
 * One action group: the first action is the group's bordered button, the
 * rest are quiet text buttons, so each group has a single visual lead.
 */
function actionGroup(title, actions, base) {
  const buttons = actions
    .map(([spec, label], index) =>
      mutationButton(
        spec,
        label,
        base,
        "",
        index === 0 ? "button button-secondary" : "button-text",
      ),
    )
    .join("")
  return `<div class="action-group"><p class="action-group-title">${escapeHtml(title)}</p><div class="action-group-buttons">${buttons}</div></div>`
}

function dangerItem(spec, label, description, base) {
  return `
    <li class="danger-item">
      <p class="danger-text"><strong>${escapeHtml(label)}</strong> <span>${escapeHtml(description)}</span></p>
      ${mutationButton(spec, label, base, DANGEROUS)}
    </li>
  `
}

/**
 * The Actions section for a table detail page, rendered after the table's
 * contents. Internal tables get nothing; exposed tables get only the
 * exposure and index/constraint workflows the frozen executor allows, with
 * a note explaining the rest. Destructive commands (drop table, disable row
 * security) live in a separate danger zone below the safe actions.
 */
export function renderTableActions(model) {
  if (model.classification !== "operator") {
    return ""
  }
  const base = { schema: model.schema, table: model.name }
  const groups = []
  const danger = []
  if (model.exposed) {
    groups.push(
      actionGroup("Exposure", [["exposure.unexpose", "Unexpose table"]], base),
    )
  } else {
    groups.push(
      actionGroup(
        "Structure",
        [
          ["column.add", "Add column"],
          ["table.rename", "Rename table"],
        ],
        base,
      ),
      actionGroup(
        "Row security",
        model.rlsEnabled
          ? [
              ["policy.create", "Add ownership policy"],
              ["policy.remove", "Remove ownership policy"],
            ]
          : [
              ["rls.enable", "Enable row security"],
              ["policy.create", "Add ownership policy"],
              ["policy.remove", "Remove ownership policy"],
            ],
        base,
      ),
      actionGroup("Exposure", [["exposure.expose", "Expose table"]], base),
    )
    if (model.rlsEnabled) {
      danger.push(
        dangerItem(
          "rls.disable",
          "Disable row security",
          "Every row becomes visible to any role with table privileges.",
          base,
        ),
      )
    }
    danger.push(
      dangerItem(
        "table.drop",
        "Drop table",
        "Deletes the table and all of its rows. This cannot be undone.",
        base,
      ),
    )
  }
  groups.push(
    actionGroup(
      "Indexes and constraints",
      [
        ["index.create", "Create index"],
        ["unique.add", "Add unique constraint"],
        ["fk.add", "Add foreign key"],
      ],
      base,
    ),
  )

  const note = model.exposed
    ? `<p class="callout callout-info action-note">This table is exposed to the data API, so structural changes, row-security changes, and policy changes are unavailable. Unexpose it first; indexes and constraints stay manageable.</p>`
    : ""
  const dangerZone =
    danger.length === 0
      ? ""
      : `
    <section class="panel danger-zone" aria-labelledby="table-danger-heading">
      <h2 id="table-danger-heading">Danger zone</h2>
      <ul class="danger-list">${danger.join("")}</ul>
    </section>
  `
  return `
    <section class="panel" aria-labelledby="table-actions-heading">
      <h2 id="table-actions-heading">Actions</h2>
      ${note}
      <div class="action-groups">${groups.join("")}</div>
    </section>
    ${dangerZone}
  `
}

/**
 * Per-column actions, collapsed into a native <details> row menu so the
 * table stays scannable; it is keyboard-operable without any script. The
 * managed id column is lifecycle-owned, so it gets none; exposed tables
 * render no actions column at all (callers check). Every label names its
 * column so the accessible name disambiguates the identical items across
 * one table. Change type appears only when the frozen safe-conversion
 * matrix has a target for the column's catalogue rendering.
 */
export function renderColumnActions(model, column) {
  if (model.classification !== "operator" || model.exposed) {
    return ""
  }
  if (column.name === "id") {
    return ""
  }
  const ctx = { schema: model.schema, table: model.name, column: column.name }
  const buttons = [
    ["column.rename", `Rename ${column.name}`],
    ["column.default.set", `Set default on ${column.name}`],
    ["column.default.drop", `Drop default on ${column.name}`],
    ["column.not_null.set", `Set not null on ${column.name}`],
    ["column.nullable", `Allow null on ${column.name}`],
  ]
  if (safeChangeTargets(model, column.name).length > 0) {
    buttons.push(["column.type.change", `Change type of ${column.name}`])
  }
  buttons.push(["column.drop", `Drop ${column.name}`, DANGEROUS])
  const items = buttons
    .map(
      ([spec, label, extra]) =>
        `<li>${mutationButton(spec, label, ctx, extra ?? "", "menu-item")}</li>`,
    )
    .join("")
  return `<details class="row-menu"><summary>Actions<span class="visually-hidden"> for ${escapeHtml(column.name)}</span></summary><ul class="row-menu-list">${items}</ul></details>`
}

/** Per-index drop button (standalone indexes only). */
export function renderIndexActions(model, index) {
  if (model.classification !== "operator") {
    return ""
  }
  return mutationButton(
    "index.drop",
    `Drop ${index.name}`,
    { schema: model.schema, table: model.name, name: index.name },
    "",
    "button-text row-drop",
  )
}

/**
 * Per-constraint drop button for manageable classifications only; primary
 * keys, check, and exclusion constraints refuse server-side and get no
 * button.
 */
export function renderConstraintActions(model, constraint) {
  if (model.classification !== "operator") {
    return ""
  }
  if (
    constraint.classification !== "unique" &&
    constraint.classification !== "foreign_key"
  ) {
    return ""
  }
  return mutationButton(
    "constraint.drop",
    `Drop ${constraint.name}`,
    { schema: model.schema, table: model.name, name: constraint.name },
    "",
    "button-text row-drop",
  )
}

/** The "Create table" button rendered on each operator schema overview card. */
export function renderCreateTableButton(schemaName) {
  return `<button type="button" class="button-text" data-action="mutation-open" data-spec="table.create" data-schema="${escapeHtml(schemaName)}">Create table</button>`
}

// --- typed mutation form rendering -----------------------------------------

let fieldCounter = 0

function fieldId() {
  fieldCounter += 1
  return `mf-${fieldCounter}`
}

function renderField(field, values, ctx) {
  const id = fieldId()
  const value = values[field.name]
  const hint = field.hint
    ? `<p class="field-hint">${escapeHtml(field.hint)}</p>`
    : ""
  if (field.kind === "select") {
    const placeholder = field.placeholder
      ? `<option value=""${value ? "" : " selected"}>${escapeHtml(field.placeholder)}</option>`
      : ""
    const optionList =
      typeof field.options === "function" ? field.options(ctx) : field.options
    const options = optionList
      .map(
        (option) =>
          `<option value="${escapeHtml(option)}"${value === option ? " selected" : ""}>${escapeHtml(option)}</option>`,
      )
      .join("")
    return `
      <div class="field" data-field="${escapeHtml(field.name)}"${field.visibleWhen ? ' data-conditional="true"' : ""}>
        <label for="${id}">${escapeHtml(field.label)}</label>
        <select id="${id}" name="${escapeHtml(field.name)}">${placeholder}${options}</select>
        ${hint}
      </div>
    `
  }
  if (field.kind === "checkbox") {
    return `
      <div class="field field-checkbox" data-field="${escapeHtml(field.name)}">
        <input id="${id}" type="checkbox" name="${escapeHtml(field.name)}"${value === true ? " checked" : ""} />
        <label for="${id}">${escapeHtml(field.label)}</label>
        ${hint}
      </div>
    `
  }
  if (field.kind === "columnPicker" || field.kind === "uuidColumnPicker") {
    const all = ctx.model?.columns ?? []
    const columns =
      field.kind === "uuidColumnPicker"
        ? all.filter((column) => column.renderedType === "uuid")
        : all
    const pickers = columns
      .map(
        (column) => `
          <label class="pick">
            <input type="checkbox" name="${escapeHtml(field.name)}" value="${escapeHtml(column.name)}"${Array.isArray(value) && value.includes(column.name) ? " checked" : ""} />
            ${escapeHtml(column.name)}
          </label>
        `,
      )
      .join("")
    const body =
      columns.length === 0
        ? `<p class="field-hint">This table reports no ${field.kind === "uuidColumnPicker" ? "uuid " : ""}columns to pick from.</p>`
        : pickers
    return `
      <fieldset class="field" data-field="${escapeHtml(field.name)}">
        <legend>${escapeHtml(field.label)}</legend>
        ${body}
        ${hint}
      </fieldset>
    `
  }
  // kind === "text"
  const placeholder = field.placeholder
    ? ` placeholder="${escapeHtml(field.placeholder)}"`
    : ""
  return `
    <div class="field" data-field="${escapeHtml(field.name)}"${field.visibleWhen ? ' data-conditional="true"' : ""}>
      <label for="${id}">${escapeHtml(field.label)}</label>
      <input id="${id}" type="text" name="${escapeHtml(field.name)}" value="${escapeHtml(value ?? "")}"${placeholder} />
      ${hint}
    </div>
  `
}

/**
 * One editable create-table column row. Values are read back positionally
 * from data-col attributes, so rows carry no indexed names.
 */
export function renderColumnRow(values) {
  const nameId = fieldId()
  const typeId = fieldId()
  const nullableId = fieldId()
  const kindId = fieldId()
  const literalId = fieldId()
  const literalVisible = values.default_kind === "literal"
  return `
    <div class="column-row" data-column-row>
      <div class="field">
        <label for="${nameId}">Column name</label>
        <input id="${nameId}" type="text" data-col="name" value="${escapeHtml(values.name ?? "")}" />
      </div>
      <div class="field">
        <label for="${typeId}">Type</label>
        <select id="${typeId}" data-col="type">
          ${COLUMN_TYPE_OPTIONS(values.type)}
        </select>
      </div>
      <div class="field field-checkbox">
        <input id="${nullableId}" type="checkbox" data-col="nullable"${values.nullable === true ? " checked" : ""} />
        <label for="${nullableId}">Nullable</label>
      </div>
      <div class="field">
        <label for="${kindId}">Default</label>
        <select id="${kindId}" data-col="default_kind">
          ${DEFAULT_KIND_OPTIONS(values.default_kind)}
        </select>
      </div>
      <div class="field"${literalVisible ? "" : " hidden"} data-col-field="default_value">
        <label for="${literalId}">Literal default (JSON)</label>
        <input id="${literalId}" type="text" data-col="default_value" placeholder='"untitled", 42, true, null' value="${escapeHtml(values.default_value ?? "")}" />
      </div>
      <button type="button" class="button-text column-row-remove" data-action="column-row-remove">Remove</button>
    </div>
  `
}

function optionsList(options, selected) {
  return options
    .map(
      (option) =>
        `<option value="${escapeHtml(option)}"${selected === option ? " selected" : ""}>${escapeHtml(option)}</option>`,
    )
    .join("")
}

function COLUMN_TYPE_OPTIONS(selected) {
  return optionsList(
    [
      "text",
      "integer",
      "bigint",
      "boolean",
      "uuid",
      "timestamp",
      "timestamptz",
      "date",
      "numeric",
      "jsonb",
    ],
    selected,
  )
}

function DEFAULT_KIND_OPTIONS(selected) {
  return optionsList(
    ["none", "literal", "current_timestamp", "random_uuid"],
    selected,
  )
}

/** Why Apply is (un)locked, shown beside the button and wired via aria-describedby. */
export const APPLY_REASONS = Object.freeze({
  initial: "Locked: run a dry run first.",
  ready: "Dry run passed. Apply runs exactly the previewed command.",
  stale: "Locked: values changed since the preview. Run the dry run again.",
})

/**
 * The full mutation form for one spec. The form is rendered once; app.js
 * reads values back from the DOM, toggles the conditional fields and the
 * apply button, and injects feedback into the slot at the bottom.
 */
export function renderMutationForm(spec, ctx, values, idempotencyKey) {
  const confirmField =
    spec.confirmValue === undefined
      ? ""
      : `
        <div class="field callout callout-danger confirm-field" data-field="confirm">
          <label for="mf-confirm">${escapeHtml(spec.confirmLabel)}</label>
          <input id="mf-confirm" type="text" name="confirm" autocomplete="off" spellcheck="false" />
          <p class="field-hint">Exact value: <code>${escapeHtml(spec.confirmValue(ctx))}</code></p>
        </div>
      `
  const fields =
    spec.columnRowFields !== undefined
      ? `
        <div class="field">
          <label for="mf-schema">Schema</label>
          <input id="mf-schema" type="text" name="schema" value="${escapeHtml(values.schema ?? "")}" />
          <p class="field-hint">Must be a schema the schema-admin role can create tables in.</p>
        </div>
        <div class="field">
          <label for="mf-table">Table name</label>
          <input id="mf-table" type="text" name="table" value="${escapeHtml(values.table ?? "")}" />
        </div>
        <fieldset class="field column-editor">
          <legend>Columns</legend>
          ${values.columns.map((column) => renderColumnRow(column)).join("")}
          <button type="button" class="button-text" data-action="column-row-add">+ Add column</button>
        </fieldset>
      `
      : spec.fields.map((field) => renderField(field, values, ctx)).join("")

  return `
    <a href="#table/${encodeURIComponent(ctx.schema)}/${encodeURIComponent(ctx.table ?? "")}" class="back-link" data-action="mutation-cancel">&larr; Back to ${escapeHtml(ctx.table === undefined ? "schemas" : `${ctx.schema}.${ctx.table}`)}</a>
    <section class="panel mutation-panel" aria-labelledby="mutation-heading">
      <h2 id="mutation-heading" class="visually-hidden">${escapeHtml(spec.heading(ctx))}</h2>
      <p class="form-description">${escapeHtml(spec.description(ctx))}</p>
      <form id="mutation-form" data-spec="${escapeHtml(spec.id)}" data-step="preview" novalidate>
        ${fields}
        ${confirmField}
        <div class="field key-field">
          <label for="mf-idempotency-key">Idempotency key</label>
          <input id="mf-idempotency-key" class="key-chip-input" type="text" value="${escapeHtml(idempotencyKey)}" readonly />
          <p class="field-hint">Reusing a recorded key replays the recorded outcome instead of re-executing.</p>
        </div>
        <div class="form-errors" data-role="form-errors" hidden></div>
        <ol class="steps" aria-label="Workflow">
          <li class="step step-preview"><span class="step-num" aria-hidden="true">1</span>Preview (dry run)</li>
          <li class="step step-apply"><span class="step-num" aria-hidden="true">2</span>Apply</li>
        </ol>
        <div class="form-actions">
          <button type="submit" class="button button-secondary" data-mode="dry-run">Dry run</button>
          <button type="submit" class="button" aria-describedby="apply-hint" data-mode="apply" disabled>Apply change</button>
          <button type="button" class="button-text" data-action="mutation-cancel">Cancel</button>
        </div>
        <p class="apply-hint" id="apply-hint" data-role="apply-hint"><span class="apply-lock" aria-hidden="true"></span><span data-role="apply-reason">${escapeHtml(APPLY_REASONS.initial)}</span></p>
      </form>
      <div class="mutation-feedback" data-role="mutation-feedback" aria-live="polite"></div>
    </section>
  `
}

/** Validation failures, announced assertively. */
export function renderFormErrors(errors) {
  const items = errors.map((error) => `<li>${escapeHtml(error)}</li>`).join("")
  return `<div class="form-error-banner" role="alert"><p>Fix the following and try again:</p><ul>${items}</ul></div>`
}

/** The dry-run preview: the command compiled and preflighted, nothing ran. */
export function renderMutationPreview(summary, idempotencyKey) {
  return `
    <div class="banner banner-preview" tabindex="-1">
      <p><strong>Dry run succeeded.</strong> ${escapeHtml(summary)}</p>
      <p class="banner-meta">Key <code>${escapeHtml(idempotencyKey)}</code> &middot; nothing changed. Review the command, then apply it.</p>
    </div>
  `
}

function resultCommand(record) {
  if (record === null) {
    return ""
  }
  const label = commandLabel(record.command_type)
  const type = `<code>${escapeHtml(record.command_type)}</code>`
  return label === null ? type : `${escapeHtml(label)} (${type})`
}

/** The recorded outcome of a real execution. */
export function renderMutationResult(record, replayed) {
  const statements =
    record !== null &&
    typeof record.result === "object" &&
    record.result !== null &&
    typeof record.result.statement_count === "number"
      ? ` ${record.result.statement_count} statement(s) executed.`
      : ""
  const replayNote = replayed
    ? " This key was already recorded, so the recorded outcome was replayed without re-executing."
    : ""
  return `
    <div class="banner banner-success" tabindex="-1">
      <p><strong>${replayed ? "Already applied." : "Change applied."}</strong> ${resultCommand(record)} finished with status ${escapeHtml(record === null ? "" : record.status)}.${statements}${replayNote}</p>
      <p class="banner-meta">Recorded under key <code>${escapeHtml(record === null ? "" : record.idempotency_key)}</code>.</p>
    </div>
  `
}

/** A safe server failure: frozen code and message only, plus field details. */
export function renderMutationFailure(code, message, details) {
  const detailEntries =
    details !== null && typeof details === "object"
      ? Object.entries(details)
      : []
  const detailList =
    detailEntries.length === 0
      ? ""
      : `<ul>${detailEntries
          .map(
            ([field, detail]) =>
              `<li>${escapeHtml(field)}: ${escapeHtml(typeof detail === "string" ? detail : JSON.stringify(detail))}</li>`,
          )
          .join("")}</ul>`
  return `
    <div class="banner banner-error" role="alert" tabindex="-1">
      <p><strong class="mono">${escapeHtml(code)}.</strong> ${escapeHtml(message)}</p>
      ${detailList}
    </div>
  `
}

/** The 429 note for forms: never auto-submits a mutation. */
export function renderMutationRateLimited(retryAfter) {
  const wait = retryAfter === null ? "a short while" : `${retryAfter} seconds`
  return `
    <div class="banner banner-error" role="alert" tabindex="-1">
      <p><strong class="mono">RATE_LIMITED.</strong> The server is limiting admin requests. Wait <strong class="countdown">${escapeHtml(wait)}</strong> and try again.</p>
    </div>
  `
}

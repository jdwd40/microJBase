// Unit coverage for the management UI render functions: exact markup,
// escaping of hostile catalogue data, and every state panel. Render
// functions are pure (view model -> HTML string), so the assertions run in
// Node without a DOM.

import { describe, expect, it } from "vitest"

// @ts-expect-error plain-JS browser module, untyped import boundary
import * as render from "../../../../admin-ui/render.js"
// @ts-expect-error plain-JS browser module, untyped import boundary
import * as viewModels from "../../../../admin-ui/view-models.js"

import { fixtureHistoryEnvelope, fixtureSnapshot } from "./fixtures.js"

describe("render.renderLogin", () => {
  it("renders a labelled password form without an error by default", () => {
    const html = render.renderLogin(null)
    expect(html).toContain('for="operator-token"')
    expect(html).toContain('type="password"')
    expect(html).toContain('autocomplete="off"')
    expect(html).not.toContain("action=")
    expect(html).not.toContain("form-error")
  })

  it("announces errors with role=alert", () => {
    const html = render.renderLogin("The operator token was rejected.")
    expect(html).toContain('role="alert"')
    expect(html).toContain("The operator token was rejected.")
  })
})

describe("state panels", () => {
  it("renders a loading panel with a decorative spinner", () => {
    const html = render.renderLoading("Loading schemas", "Fetching…")
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain("Fetching…")
  })

  it("renders empty, error (with retry), and rate-limited panels", () => {
    expect(render.renderEmpty("No schemas", "Nothing here.")).toContain(
      "Nothing here.",
    )
    const error = render.renderError("Something went wrong", "Boom")
    expect(error).toContain('role="alert"')
    expect(error).toContain('data-action="retry"')
    expect(render.renderRateLimited(42)).toContain("42 seconds")
    expect(render.renderRateLimited(null)).toContain("a short while")
  })

  it("marks the active navigation item", () => {
    expect(render.renderNav("schemas")).toContain(
      'data-nav="schemas" aria-current="page"',
    )
    expect(render.renderNav("history")).toContain(
      'data-nav="history" aria-current="page"',
    )
    expect(render.renderNav("schemas")).not.toContain(
      'data-nav="history" aria-current',
    )
  })
})

describe("render.renderSchemaList", () => {
  it("renders every schema with tables, badges, and column counts", () => {
    const html = render.renderSchemaList(
      viewModels.summarizeSnapshot(fixtureSnapshot),
    )
    expect(html).toContain('id="schema-app"')
    expect(html).toContain('id="schema-microjbase"')
    expect(html).toContain("No tables in this schema.")
    expect(html).toContain('data-action="open-table"')
    expect(html).toContain('data-schema="app"')
    expect(html).toContain('data-table="todos"')
    expect(html).toContain("Exposed as todos")
    expect(html).toContain("RLS forced")
    expect(html).toContain("badge-internal")
  })

  it("escapes hostile schema and table names", () => {
    const hostile = {
      schemas: [
        {
          name: 'evil"><script>',
          owner: "o",
          classification: "operator",
          tables: [
            {
              schema: 'evil"><script>',
              name: "<img onerror=x>",
              kind: "regular",
              classification: "operator",
              exposed: false,
              alias: null,
              rlsEnabled: false,
              rlsForced: false,
              columnCount: 1,
            },
          ],
        },
      ],
      migrations: [],
    }
    const html = render.renderSchemaList(hostile)
    expect(html).not.toContain("<script>")
    expect(html).not.toContain("<img onerror=x>")
    expect(html).toContain("&lt;img onerror=x&gt;")
  })

  it("renders the no-schemas empty state", () => {
    const html = render.renderSchemaList({ schemas: [], migrations: [] })
    expect(html).toContain("No schemas")
  })

  it("keeps the Create table action on schemas whose tables are all empty", () => {
    const html = render.renderSchemaList({
      schemas: [
        { name: "app", owner: "o", classification: "operator", tables: [] },
      ],
      migrations: [],
    })
    expect(html).toContain("No tables in this schema.")
    expect(html).toContain('data-spec="table.create"')
    expect(html).not.toContain("No schemas")
  })
})

describe("render.renderTableDetail", () => {
  const model = viewModels.tableDetailModel(
    fixtureSnapshot.schemas[0]!.tables[0]!,
  )

  it("renders summary, columns, constraints, and indexes sections", () => {
    const html = render.renderTableDetail(model)
    expect(html).toContain("app.todos")
    expect(html).toContain("Exposed as todos")
    expect(html).toContain("Enabled, forced")
    expect(html).toContain('id="table-columns-heading"')
    expect(html).toContain('id="table-constraints-heading"')
    expect(html).toContain('id="table-indexes-heading"')
    expect(html).toContain("todos_owner_fkey")
    expect(html).toContain(
      'References <span class="mono">app.users (id)</span>',
    )
    expect(html).toContain("CASCADE")
    expect(html).toContain("todos_expr_idx")
    expect(html).toContain("expression")
  })

  it("escapes hostile column names in every table", () => {
    const hostile = viewModels.tableDetailModel({
      ...fixtureSnapshot.schemas[0]!.tables[0]!,
      columns: [
        {
          ordinal: 1,
          name: "<script>alert(1)</script>",
          isNullable: true,
          defaultExpression: null,
          generated: "none",
          identity: "none",
          renderedType: "text",
        },
      ],
    })
    const html = render.renderTableDetail(hostile)
    expect(html).not.toContain("<script>alert(1)</script>")
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
  })

  it("renders empty rows for tables without constraints or indexes", () => {
    const bare = viewModels.tableDetailModel(
      fixtureSnapshot.schemas[1]!.tables[0]!,
    )
    const html = render.renderTableDetail(bare)
    expect(html).toContain("No constraints reported on this table.")
    expect(html).toContain("No standalone indexes reported on this table.")
    expect(html).toContain("This table has no reported columns.")
  })
})

describe("render.renderHistory", () => {
  it("renders rows with UTC timestamps and error badges", () => {
    const view = viewModels.historyViewModel(fixtureHistoryEnvelope)
    const html = render.renderHistory(view)
    expect(html).toContain("2026-09-25 12:00:00 UTC")
    expect(html).toContain("schema.table.create")
    expect(html).toContain("schema.table.drop")
    expect(html).toContain("Succeeded")
    expect(html).toContain("Failed")
    expect(html).toContain("CONFLICT")
    expect(html).toContain("Showing 1&ndash;2")
  })

  it("renders the empty state with both pagination controls disabled", () => {
    const view = viewModels.historyViewModel({
      data: [],
      meta: { limit: 50, offset: 0 },
    })
    const html = render.renderHistory(view)
    expect(html).toContain("No operations recorded yet.")
    expect(html).toContain('data-action="history-prev" disabled')
    expect(html).toContain('data-action="history-next" disabled')
    expect(html).toContain("Showing 0&ndash;0")
  })

  it("keeps controls enabled when adjacent windows may exist", () => {
    const view = viewModels.historyViewModel({
      data: fixtureHistoryEnvelope.data,
      meta: { limit: 2, offset: 2 },
    })
    const html = render.renderHistory(view)
    expect(html).not.toContain('data-action="history-prev" disabled')
    expect(html).not.toContain('data-action="history-next" disabled')
  })
})

describe("render.renderStateStrip", () => {
  const base = {
    schema: "app",
    name: "t",
    kind: "regular",
    classification: "operator",
    exposed: false,
    alias: null,
    rlsEnabled: false,
    rlsForced: false,
    columnCount: 1,
  }

  it("gives every state a distinct class and a full text equivalent", () => {
    const off = render.renderStateStrip(base)
    expect(off).toContain("ind-api is-off")
    expect(off).toContain("Not exposed")
    expect(off).toContain("ind-rls is-off")
    expect(off).toContain("RLS off")
    expect(off).not.toContain("Internal object")

    const on = render.renderStateStrip({ ...base, rlsEnabled: true })
    expect(on).toContain("ind-rls is-on")
    expect(on).toContain("RLS on")

    const forced = render.renderStateStrip({
      ...base,
      rlsEnabled: true,
      rlsForced: true,
      exposed: true,
      alias: "things",
      classification: "internal",
    })
    expect(forced).toContain("ind-rls is-forced")
    expect(forced).toContain("RLS forced")
    expect(forced).toContain("ind-api is-on")
    expect(forced).toContain('title="Exposed as things"')
    expect(forced).toContain("Internal object")
  })

  it("escapes a hostile exposure alias", () => {
    const html = render.renderStateStrip({
      ...base,
      exposed: true,
      alias: '"><img onerror=x>',
    })
    expect(html).not.toContain("<img onerror=x>")
    expect(html).toContain("&quot;&gt;&lt;img onerror=x&gt;")
  })
})

describe("render.renderBreadcrumb", () => {
  it("renders nothing for top-level views", () => {
    expect(render.renderBreadcrumb([])).toBe("")
    expect(render.renderBreadcrumb([{ label: "Schemas" }])).toBe("")
  })

  it("links ancestors and marks the current page", () => {
    const html = render.renderBreadcrumb(render.tableCrumbs("app", "todos"))
    expect(html).toContain('<a class="crumb-link" href="#schemas">Schemas</a>')
    expect(html).toContain(">app<")
    expect(html).toContain('aria-current="page">todos<')
  })

  it("names an open form after its spec and links back to the table", () => {
    const spec = viewModels.mutationSpec("column.add")
    const html = render.renderBreadcrumb(
      render.mutationCrumbs(spec, { schema: "my app", table: "t/1" }),
    )
    expect(html).toContain('href="#table/my%20app/t%2F1"')
    expect(html).toContain('aria-current="page">Add column<')

    const create = render.renderBreadcrumb(
      render.mutationCrumbs(viewModels.mutationSpec("table.create"), {
        schema: "app",
      }),
    )
    expect(create).toContain('aria-current="page">Create table<')
    expect(create).not.toContain("#table/")
  })

  it("escapes hostile catalogue names in the trail", () => {
    const html = render.renderBreadcrumb(
      render.tableCrumbs("<script>", '"><img onerror=x>'),
    )
    expect(html).not.toContain("<script>")
    expect(html).not.toContain("<img onerror=x>")
    expect(html).toContain("&lt;script&gt;")
  })
})

describe("render.renderHistory labels", () => {
  it("leads with a human label, keeps the raw type and full key as text", () => {
    const view = viewModels.historyViewModel(fixtureHistoryEnvelope)
    const html = render.renderHistory(view)
    expect(html).toContain('<span class="cmd-label">Create table</span>')
    expect(html).toContain('<code class="cmd-type">schema.table.create</code>')
    const key = fixtureHistoryEnvelope.data[0]!.idempotency_key
    expect(html).toContain(`title="${key}"`)
    expect(html).toContain(`</span>${key}</span>`)
  })

  it("styles errors with the error badge, not the internal-object badge", () => {
    const view = viewModels.historyViewModel(fixtureHistoryEnvelope)
    const html = render.renderHistory(view)
    expect(html).toContain('<span class="badge badge-error">CONFLICT</span>')
    expect(html).not.toContain("badge-internal")
    expect(html).toContain("status status-failed")
    expect(html).toContain("status status-succeeded")
  })

  it("falls back to the raw type for commands without a workflow", () => {
    const html = render.renderHistory(
      viewModels.historyViewModel({
        data: [
          {
            ...fixtureHistoryEnvelope.data[0]!,
            command_type: "<b>custom.thing</b>",
          },
        ],
        meta: { limit: 50, offset: 0 },
      }),
    )
    expect(html).toContain(
      '<span class="cmd-label mono">&lt;b&gt;custom.thing&lt;/b&gt;</span>',
    )
    expect(html).not.toContain("<b>custom.thing</b>")
  })
})

describe("table detail layout (identity first, danger zone last)", () => {
  const exposedTable = fixtureSnapshot.schemas[0]!.tables[0]!
  const unexposed = viewModels.tableDetailModel({
    ...exposedTable,
    exposure: { exposed: false, alias: null },
  })

  it("shows the table identity and columns before any action", () => {
    const html = render.renderTableDetail(unexposed)
    const order = [
      'id="table-summary-heading"',
      'id="table-columns-heading"',
      'id="table-constraints-heading"',
      'id="table-indexes-heading"',
      'id="table-actions-heading"',
      'id="table-danger-heading"',
    ].map((marker) => html.indexOf(marker))
    expect(order.every((position) => position >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(html).toContain('class="state-strip"')
  })

  it("separates destructive table commands into the danger zone", () => {
    const html = render.renderTableActions(unexposed)
    const [safe, danger] = html.split('id="table-danger-heading"')
    expect(safe).not.toContain("data-dangerous")
    expect(safe).not.toContain('data-spec="table.drop"')
    expect(safe).not.toContain('data-spec="rls.disable"')
    expect(safe).toContain("Add column")
    expect(danger).toContain('data-spec="table.drop"')
    expect(danger).toContain('data-spec="rls.disable"')
    expect(danger).toContain("cannot be undone")

    const rlsOff = render.renderTableActions({
      ...unexposed,
      rlsEnabled: false,
      rlsForced: false,
    })
    expect(rlsOff).toContain('data-spec="rls.enable"')
    expect(rlsOff).not.toContain('data-spec="rls.disable"')
    expect(rlsOff).toContain('data-spec="table.drop"')
  })

  it("renders no danger zone for exposed tables and an info callout instead", () => {
    const html = render.renderTableActions(
      viewModels.tableDetailModel(exposedTable),
    )
    expect(html).not.toContain("table-danger-heading")
    expect(html).not.toContain("data-dangerous")
    expect(html).toContain("callout callout-info")
  })

  it("collapses column actions into a labelled, escaped native row menu", () => {
    const column = unexposed.columns.find(
      (c: { name: string }) => c.name === "title<script>",
    )!
    const html = render.renderColumnActions(unexposed, column)
    expect(html.startsWith('<details class="row-menu"><summary>')).toBe(true)
    expect(html).toContain(
      '<span class="visually-hidden"> for title&lt;script&gt;</span>',
    )
    expect(html).toContain('class="menu-item"')
    expect(html).toContain("Drop title&lt;script&gt;")
    expect(html).not.toContain("<script>")
  })
})

describe("mutation form workflow chrome", () => {
  const ctx = { schema: "app", table: "todos", column: "title" }

  it("renders the two-step indicator and the initial apply lock reason", () => {
    const spec = viewModels.mutationSpec("column.rename")
    const html = render.renderMutationForm(
      spec,
      ctx,
      spec.initialValues(ctx),
      "ui-k",
    )
    expect(html).toContain('data-step="preview"')
    expect(html).toContain("Preview (dry run)")
    expect(html).toContain('aria-describedby="apply-hint"')
    expect(html).toContain('id="apply-hint"')
    expect(html).toContain(render.APPLY_REASONS.initial)
    expect(html).not.toContain("callout-danger")
  })

  it("styles the typed confirmation as a danger callout", () => {
    const spec = viewModels.mutationSpec("column.drop")
    const html = render.renderMutationForm(
      spec,
      ctx,
      spec.initialValues(ctx),
      "ui-k",
    )
    expect(html).toContain("callout callout-danger confirm-field")
    expect(html).toContain("<code>app.todos.title</code>")
  })

  it("names the applied command with its label and raw type", () => {
    const html = render.renderMutationResult(
      {
        command_type: "schema.column.add",
        status: "succeeded",
        idempotency_key: "k",
        result: null,
      },
      false,
    )
    expect(html).toContain("Add column (<code>schema.column.add</code>)")
  })
})

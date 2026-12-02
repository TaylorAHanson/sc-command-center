---
name: app-widget-candidates
description: Find Databricks Apps in this workspace that could be rebuilt as Command Center widgets to save money. Ranks apps by what they cost (system.billing.usage), how much they are used, and whether what they do fits a widget, then gives each good candidate Command Center "Create widget" links and a request to paste into Widget Studio. Use when asked which apps could become widgets, to cut Databricks Apps spend, or to consolidate small dashboard apps into Command Center.
---

# Databricks Apps that could be Command Center widgets

Every Databricks App runs its own compute for as long as it is running, and
that is billed whether anyone opens it or not. Many apps are a page or two of
charts and tables over Unity Catalog data. Command Center widgets do that job
inside one app that is already running, so replacing a small app with a widget
saves that app's compute. The SQL warehouse its queries use is still paid for
either way.

Work read-only. Never stop, delete or change an app, a permission or a
setting: recommend it, and leave the doing to the app's owner. Everything you
read, you read as the person asking, so you see only the apps, code and
billing data they can see. Say so when a step is blocked by access rather
than guessing.

## 0. Ask first

- **The Command Center address**, such as
  `https://command-center-prod-1234567890.aws.databricksapps.com`. Without it,
  still do the analysis and leave the links out.
- **The window**, 30 days unless they say otherwise.
- **Apps to leave out**: always Command Center itself, and any the person names.

## 1. List the apps

Use the Databricks SDK in a Python cell (`WorkspaceClient().apps.list()`, then
`apps.get(name)` for detail) or the CLI (`databricks apps list -o json`). Field
names differ between SDK versions, so print one app in full first and read from
what is there. For each app keep:

- name, id, description, URL, creator, last update
- whether it is running (`compute_status` / `app_status`)
- its declared **resources**: SQL warehouses, serving endpoints, secrets, jobs,
  databases (Lakebase), Genie spaces, Unity Catalog securables
- where its code lives (`default_source_code_path`, or the active deployment's
  `source_code_path`)

## 2. What each app costs

```sql
-- Databricks Apps cost per app over the window, in list-price dollars
SELECT
  us.usage_metadata.app_id                                   AS app_id,
  MAX(us.usage_metadata.app_name)                            AS app_name,
  SUM(us.usage_quantity)                                     AS dbus,
  SUM(us.usage_quantity * lp.pricing.effective_list.default) AS dollars,
  COUNT(DISTINCT us.usage_date)                              AS days_billed
FROM system.billing.usage us
LEFT JOIN system.billing.list_prices lp
  ON  lp.sku_name = us.sku_name
  AND lp.cloud = us.cloud
  AND lp.currency_code = 'USD'
  AND us.usage_start_time >= lp.price_start_time
  AND (lp.price_end_time IS NULL OR us.usage_start_time < lp.price_end_time)
WHERE us.billing_origin_product = 'APPS'
  AND us.usage_unit = 'DBU'
  AND us.usage_date >= DATE_SUB(CURRENT_DATE(), 30)
GROUP BY us.usage_metadata.app_id
ORDER BY dollars DESC
```

Group by `app_id`, not by name: names are reused when an app is recreated.
Scale `dollars` to a monthly run-rate. These are list prices; say so, since the
customer's contract price may be lower. If the person can't read
`system.billing`, say that and rank on the other signals.

## 3. How much each app is used

Check whether the audit log records app access here before relying on it:

```sql
SELECT service_name, action_name, COUNT(*) AS events
FROM system.access.audit
WHERE event_date >= DATE_SUB(CURRENT_DATE(), 30)
  AND (service_name ILIKE '%app%' OR action_name ILIKE '%app%')
GROUP BY ALL
ORDER BY events DESC
```

If it does, count distinct users and active days per app. If it doesn't, say
usage is unknown and list it as a question for the owner. Don't infer usage
from cost: an app costs the same whether it's opened or not.

## 4. Read what the app does

Open the code at its source path. Read `app.yaml` and the dependency file
(`requirements.txt`, `pyproject.toml` or `package.json`), then the entry point
and anything that talks to data. Write down:

- **What it shows**: each page or tab, and the charts, tables, numbers and
  filters on it.
- **Where the data comes from**: every Unity Catalog table, view or metric view
  named in SQL (as `catalog.schema.name`), Genie spaces, serving endpoints.
- **What it changes**, if anything: writes, jobs it starts, emails, files.
- **What else it needs**: secrets, outside APIs, its own login, background
  threads or schedules, file uploads, a database of its own.

## 5. Does it fit a widget?

A Command Center widget is React code that runs in the browser, inside Command
Center. It reads data through Command Center as the person looking at it (SQL
and Genie, under Unity Catalog), can draw charts and tables with libraries from
an approved CDN, and can make changes only through an action that Command
Center logs. It has no server code and holds no secrets.

**Good fit**, usually:
- read-only pages of charts, tables, KPIs and filters over Unity Catalog data
- a SQL warehouse or Genie space as its only resources
- simple writes a person approves one at a time (these become logged actions)
- few users, or used now and then, while running all the time

**Poor fit**, say why:
- needs a secret, an API key or an outside service with its own credentials
- server-side work: background jobs, schedules, long processing, file handling
- its own database (Lakebase) holding application state
- a public or high-traffic app, or its own login
- an agent or chat app with custom tools (Agent Studio may fit those instead)

Score each app **High / Medium / Low** fit and name the blockers. An app can be
partly replaced: say which pages could become widgets.

## 6. Report

Lead with a table, most money saved by good fits first:

| App | Monthly run-rate (list) | Users / active days | Fit | What it shows | Blockers |
|---|---|---|---|---|---|

Then, for each **High** or **Medium** candidate:

1. **Why it fits**, in two or three sentences, and the saving: its compute
   run-rate. Say that the warehouse cost stays.
2. **Command Center links**: one per main data asset (see the rules below).
   Each opens Widget Studio with a request about that asset ready to send.
3. **A request to paste into Widget Studio**: plain text the person reads,
   edits and sends, describing the widget to rebuild. Name its views, charts,
   filters and the assets behind each. Put names in it, never data values.
4. **Before retiring the app**: who owns it and must agree; check the widget
   with its users; then the owner stops the app (stopped apps aren't billed).
   Don't recommend deleting it until the widget has been used for a while.

## Command Center link rules

A link carries names only, and Command Center checks every value. A bad asset,
kind or source drops the whole link; a bad optional value is dropped on its
own. Build each link like this:

```
<Command Center address>/?studio=new&src=genie-code&src_name=Genie+Code
  &asset=<catalog.schema.name>&kind=<table|view|metric_view>
  [&domain=<domain-slug>&domain_name=<Domain Name>]
```

- `asset`: the Unity Catalog name, 1 to 3 dotted parts. Each part is letters,
  digits, `_` and `-`, or backticked with spaces allowed too
  (`` `my catalog`.sales.orders ``). Anything else is refused.
- `kind`: `table`, `view` or `metric_view`. A materialized or streaming table
  is a `table` here.
- `domain` (optional): lowercase letters, digits and `-`. `domain_name`
  (optional): up to 60 characters of letters, digits, single spaces and
  `& ' ( ) , . / _ -`, no quotes or line breaks.
- Leave out `back`. Command Center shows a link back only to apps its
  administrator listed, and Genie Code isn't one.
- URL-encode every value. Never put free text, data values or a prompt in a
  link: Command Center ignores it, and anyone could send a link like that.
- It only opens Widget Studio once a Command Center administrator has turned
  on **Open Widget Studio from other apps' links** (Admin Panel → Settings).
  Otherwise the link opens Command Center as normal; say so in the report.
- A widget first saved from one of these links is recorded in Command
  Center's Activity tab with "from app genie-code" and the asset, so how many
  candidates became widgets can be counted later.

Example:

```
https://command-center-prod-1234567890.aws.databricksapps.com/?studio=new&src=genie-code&src_name=Genie+Code&asset=main.ops.line_status&kind=table&domain=plant-reliability&domain_name=Plant+Reliability
```

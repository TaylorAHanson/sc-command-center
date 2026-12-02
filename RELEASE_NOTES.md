<!--
  User-facing release notes, rendered verbatim in the app under
  Resources → Release Notes (src/pages/ReleaseNotesPage.tsx imports this file).

  Conventions:
    * Newest release first. Add a new `## <version> — <YYYY-MM-DD>` block on top.
    * Group bullets under Added / Changed / Fixed. Omit groups you don't need.
    * Ship the notes in the same commit as the change. Nobody backfills these.
    * Write for the people using the app, not for reviewers. "Widget Studio has a
      Reload button" — not "added previewNonce state".
    * One bullet per user-visible change. Merge bullets about the same thing.
    * Each bullet is a bold lead naming the change, then at most one short
      sentence (~25 words in total). Say what someone can now do and where
      (menu path, button name) — not why it changed or how it was built.
    * No root causes, internal names, file or function names, or before/after
      narratives. Add a second sentence only when the reader must act.
    * Aim for a release that fits on one screen.
    * Example: - **Stop the agent.** A Stop button replaces Send while the
      assistant is working.
  This comment is an HTML comment, so it never renders in the app.
-->

# Release Notes

## 2.1.0 — 2026-11-12

### Added

- **Follow the latest widget version.** A card's version box starts on **Latest**, which picks up each new publish; choose a number to pin it, and **Latest** to follow again.
- **Start a widget from a data catalog.** With **Open Widget Studio from other apps' links** on in Admin Panel → Settings, a catalog's **Create widget in Command Center** button opens Widget Studio with a request ready to send.
- **Move a view to another app.** **Export to file** in a view's **⋯** menu downloads it with its widgets; **Import view…** in the sidebar opens it as your own draft.
- **Discover.** **Browse views** opens a page to search every view you can open, browse rails such as Featured and Popular this month, and filter by domain or owner.
- **Search by meaning.** With hybrid search on (Admin Panel → Settings → **Search**), Discover finds views by what they're about, so "late shipments" finds "Delayed deliveries".
- **Favorites and Recent.** Star a view to keep it at the top of the sidebar, and drag or press Alt+↑/↓ to reorder; **Recent** lists the last five views you opened.
- **Search from the sidebar.** Matching views appear as you type, Enter shows them all in Discover, and **New for you** links to views shared with you lately.
- **Feature, certify or hide views.** Administrators **Feature** or **Certify** a view from its **⋯** menu in Discover; anyone can **Hide from rails** to stop seeing it recommended.
- **Unpublished views in Mine.** Discover's **Mine** lists the views you've never published first, marked **Not published yet**.
- **Sort Discover's list by its columns.** In list layout, click **Viewers** to sort by popularity, or **Stars**, **Updated** or **Name**; **Featured** and **New for you** have a **Sort** menu too.
- **Links keep what you see.** A view's filters and widget settings are saved in its address, so a reload, Back or **Copy link** opens it exactly as it was.
- **Widgets can keep their settings in the link.** Widget Studio builds sorts, searches and date ranges to be saved in the view's link; ask the agent to leave any out.
- **Email from widgets.** A widget's email button opens a **Send** dialog where you choose recipients, preview the email and send it.
- **Emails can carry more.** Widget Studio builds emails with formatted layouts, several tables, chart pictures and text, CSV, JSON or image files.
- **Agents can draft emails.** Turn on **Draft emails** in an agent's Settings in Agent Studio; you review its draft in the **Send** dialog and send it yourself.
- **Email settings.** Admin Panel → Settings → **Email** sets the From address, which domains email may go to, and per-person limits. Email stays off until Amazon SES is set up.
- **Schedule a report.** A widget's **Schedule** button emails its results to you hourly, daily, weekly or monthly; ask Widget Studio to add one.
- **My schedules.** Resources → **My schedules** lists your schedules with their last and next runs: **Run now**, pause, edit, delete or see each one's history.
- **Schedules look after themselves.** A banner and emails remind you before your connection ends, and a schedule that fails 3 runs in a row pauses and tells you.
- **Set up scheduling.** Paste your OAuth app connection's client id under Admin Panel → Settings → **Scheduling**, which also sets limits; the User Guide shows how.
- **See what's set up.** A **Setup** card at the top of Admin Panel → Settings lists optional features, whether each is ready, and the next step if not.
- **See who did what.** Admin Panel → **Activity** lists publishing, sharing, deletes, studio generations, chats and setting changes, and who is active now; kept 365 days by default.
- **Open anything from Content.** Admin Panel → Content has **Open** on views and **Edit** on widgets and agents, going straight to the view or its studio.
- **Clone, Edit and Delete in the Widget Library's list view.** Hover a row for the same icons as a card; **Status** now shows the **PAGE** badge too.
- **Search, filter and sort Action Logs.** Admin Panel → Action Logs searches the whole log, filters by widget, action, user, domain or dates, sorts any column and pages through every entry.
- **Unused views and widgets are archived.** After 60 days without use they leave Discover, the sidebar and the Widget Library, never deleted; set the days in Admin Panel → Settings → **Unused content**.
- **Archive and restore widgets.** Widget Studio has **Archive** and **Restore**, and the Widget Library lists your archived widgets; views that show one keep showing it.
- **Archived views say so.** A link to an archived view shows who archived it and when, with **Restore** for the people who manage it.

### Changed

- **Attach up to 15 files.** A conversation in Widget Studio or the assistant now takes 15 attached files instead of five.
- **Reset is back above the chat.** Widget Studio's **Reset**, to start a new widget, sits beside Agent settings instead of in the **⋯** menu.
- **Widget Studio asks before using Genie.** It shows each question and why: **Allow once**, **Always allow** or **Continue without Genie**. Change it under Agent settings → **Genie**.
- **A shorter sidebar.** **Favorites** and **Recent** never list a view twice; **My views** and **Browse views** open Discover, replacing the **My views** and **Shared with me** lists.
- **Opens where you left off.** Opening the app without a link shows the view you opened last.
- **Faster start with many views.** The app loads only the views you open, not every view shared with you.
- **Copy, rename and delete from the ⋯ menu.** A view's ⋯ menu has **Make a copy**, **Rename…** and **Delete view…** (**Archive view…** once it's shared).
- **Scheduled emails go only to you.** A schedule that named other people now emails just you; to share results, use a widget's **Send** dialog.
- **Content archives widgets too.** Admin Panel → Content can archive and restore widgets as well as views, and marks what was archived for going unused.
- **Reload once after the update.** A tab left open from before this release shows an empty sidebar until you reload it.

### Fixed

- **Links survive signing in.** A view link that asks you to sign in first now opens the view afterwards, instead of your last view or the Welcome panel.
- **A link that can't open says why.** A view that isn't shared with you, or didn't load, shows a message with **Try again** instead of the Welcome panel.
- **Action Logs times are in your time zone.** Timestamps match the Activity tab instead of being shown hours off.
- **Only Administrators can read Action Logs.** The app refuses the action log to everyone else; everyone's actions are still recorded.
- **Pinned widget versions hold in a view's draft.** A card pinned to a version shows it even while you have unpublished widget changes.
- **Discard draft in Widget Studio updates the bar.** After discarding, the bar shows **Published** at once instead of still offering **Publish** and **Discard draft**.

## 2.0.1 — 2026-11-11

### Fixed

- **Agents can use a single Genie space.** A Genie space picked under **Tools** in Agent Studio now answers, with its SQL and results, instead of failing.
- **Slow tools no longer give up after a few seconds.** SQL and other tool calls wait up to the **Tool call timeout** in Admin Panel → Settings.

## 2.0.0 — 2026-11-09

### Added

- **Share like a Databricks dashboard.** **Share** on a view, widget or agent gives people, groups or everyone in this app **Can use** or **Can manage**.
- **Drafts and Publish.** Your edits save to a draft only you and other managers see; **Publish** makes them what everyone else sees, with **History** to revert.
- **Unpublished changes are marked.** A dot beside a view in the sidebar means it has changes you haven't published yet.
- **Shared with me.** The sidebar lists **My views**, **Shared with me** and **Archived**; hover a shared view to **Copy** it or **Close** it.
- **See who something is shared with.** Anyone who can use a view, widget or agent can open **Share** to see its access list, and copy a view's link.
- **Share from the Widget Library.** Hover a widget and click the share icon, without opening Widget Studio.
- **Publishing a view checks its widgets.** The Publish dialog lists unpublished widgets and agents on the view and offers to publish them too.
- **Save a copy of an agent.** In Agent Studio, an agent you can use but not manage offers **Save a copy** to make your own.
- **Retry the upgrade.** If the Admin Panel says the move to sharing didn't finish, **View details** has a **Retry** button.

### Changed

- **The Workspace switcher is gone.** Your Dev and Test work is now a draft; unsaved Widget Studio sessions from before the upgrade aren't restored.
- **Anyone can build.** Widget Studio and Agent Studio are open to everyone, and what you build is private until you share it.
- **Links open only for people something is shared with.** Everyone who could open a view before still can; an archived view's link stops opening.
- **A standalone view's link shows the published version.** It's read-only there; people who manage it use **Edit** to change it.
- **A simpler view header.** A chip beside the name reads **Not published yet**, **Published** or **Unpublished changes**; **Share** and **Publish** sit on the right.
- **Occasional view actions moved to the ⋯ menu.** Layout, **Add a tab…**, **View settings…**, **Lock layout**, **Version history…** and **Discard draft…** moved there.
- **Publish shows only when there's something to publish.** The **Draft** / **Published** switch likewise appears only with unpublished changes, in views and both studios.
- **Closing your own view asks first.** The × in **My views** deletes a private view and archives one you've shared.
- **Unpublished widgets show "Not published yet".** People who can only use a view see that card until the widget is published.
- **Widget Studio saves drafts.** **Save draft** keeps your work, and the bar under the tabs holds **Publish**, **Discard**, **Certify** and **Share**.
- **Publishing a widget checks it again.** Publish runs the same safety check as saving, so a widget that fails it stays unpublished.
- **Certify applies to the latest published version.** Only people who can manage a widget certify it, from the bar in Widget Studio.
- **The certified-widgets setting covers shared views.** **Shared views may only contain certified widgets** applies to any view shared beyond its owner.
- **Widget Library filters by who built it.** **Mine** and **Shared with me** go by author, and a chip marks widgets you manage with unpublished work.
- **A shared view brings its widgets.** They show on the view but aren't added to your Widget Library.
- **The agent picker lists published agents you can use.** Chat always runs the published version; any other agent answers "That agent isn't available to you."
- **Domains are filters only.** They help you find things in the Widget Library and no longer decide who gets access.
- **Admin Panel → Content and Administrators replace promotion and Role Mappings.** Administrators can find any view, widget or agent and choose who else administers the app.
- **Check your Administrators.** If nobody administered the app before the upgrade, the workspace's users group was added; change that under Admin Panel → Administrators.
- **Older Data Migration snapshots still import.** Their role mappings become sharing and Administrators, the same way this app's own did.

## 1.17.0 — 2026-10-27

### Added

- **Choose the MCP servers agents can use.** Admins add servers such as `system.ai.atlassian` (Jira and Confluence) under **Admin Panel → Settings**, with no redeploy.
- **Agent Studio says when a server needs you to sign in.** A note names the server instead of leaving its tools missing.

### Changed

- **Switch a tab between grid and full page from the header.** **Grid / Full page** is always shown to editors, even on a view with one tab.
- **SQL is no longer a Widget Studio data source.** The agent writes and checks its own queries; widgets already saved with SQL keep working and show it read-only.
- **Genie's ask tool is now Genie One.** Agent Studio lists it as `genie_one`, and agents saved with the old `genie_ask` keep working.

### Fixed

- **Send screenshot to agent works again.** Images from other sites in a widget no longer make the capture fail.
- **Widget Studio's preview stays centred and resizable.** A card can't be dragged wider than the preview area, so you can always shrink it again.
- **Re-saving a widget no longer duplicates its Data Source setting** in the gear of placed cards.

## 1.16.0 — 2026-10-26

### Changed

- **Embed other Databricks Apps in widgets.** Admins list allowed apps, or whole workspaces, under **Admin Panel → Settings → Databricks Apps widgets may embed or call**.

## 1.15.0 — 2026-10-09

### Added

- **Switch Dev, Test and Prod in this app.** **Workspace** in the sidebar shows that workspace's widgets and views and reopens on the one you last chose; Dev and Test need Editor or Admin.
- **Links open the workspace they were copied in.** Send a Test link to testers and a Prod link to users; without access to Dev or Test, a link opens Prod and says so.
- **One set of permissions for the whole app.** A role mapping applies in Dev, Test and Prod alike, whichever workspace you had selected when adding it.
- **Ask Widget Studio for runtime parameters.** The agent can add validated text, number, choice and long-text fields and make settings optional or required before placement.
- **Widgets can fetch every row.** A widget that filters, totals or charts its query gets the whole result, however large; admins set the ceiling in **Admin Panel → Settings**.
- **Give an agent a Genie space.** Agent Studio's tool list now includes every Genie space you can open; switch on **Genie spaces** above the list to see them.
- **More tools in Agent Studio.** The list now also offers Unity Catalog functions, vector search indexes and external MCP connections you can reach; they start hidden, so switch on a chip to see them.

- **A User Guide with pictures, search and links.** Open **Resources → User Guide** to follow screenshots step by step, search every page, and copy a link to any heading.

### Changed

- **Genie spaces show their real name.** In Agent Studio's tool list a space is named as you know it, instead of a long string of letters and digits.
- **Genie moved to Databricks' new Genie One server.** The old one shuts down on October 31; your agents keep their Genie tools, and a question Genie can only partly answer now returns what it has instead of waiting out the clock.
- **The assistant answers how-to questions from the new guide.** It now knows the Admin Panel tabs, Action Logs, the Settings limits, Agent Studio's tabs and the Widget Library, and no longer describes a "+" button or a shield icon that aren't there.
- **The assistant's message box grows as you type.** It shows up to about nine lines before scrolling, instead of one.
- **Editing a view looks like its Preview.** The header takes the view's title, logo, font and header color, and **No header** moves the editing buttons to the bottom left.
- **Save writes to the workspace you're in.** Widget Studio no longer always saves to Dev — pick Dev in **Workspace** to author, then promote.
- **Widget settings are per workspace.** Required parameters open when a widget is dropped; use each promoted card's gear for values that differ in Dev, Test and Prod.
- **Widget Studio flags fixed row counts.** Code asking for a set number of rows gets a warning, since its results go wrong once the data grows past it.

### Fixed

- **The page header names the page.** User Guide, Release Notes, Getting Started and Admin Panel no longer show the last view you had open.
- **Dropping a widget adds it once.** A single drop can no longer place the same widget more than once.
- **Genie spaces and their internal tools no longer look alike.** In Agent Studio, a space's hidden poll tool now reads "Space name · poll response" instead of repeating the space's name.
- **Many tools no longer hide others in Agent Studio.** Workspaces with a lot of function schemas now list their external MCP connections too, and tools that were refused while listing are retried.
- **Large query results no longer fail.** A widget query returning more than about 25 MB now loads instead of erroring.
- **Long Agent Studio drafts no longer end in "network error".** A draft that researches with Genie for minutes now finishes and lands in the editor.
- **Agent Studio no longer flags Genie's poll tool as missing.** The app waits for Genie's answer itself, so drafts don't need it.
- **A dark Header now saves.** **Settings → Look → Header** keeps **The dark color** after Save instead of going back to White.
- **The assistant blends into dark views.** On a dark background its replies and message box are translucent instead of bright white.
- **A dark Header colors the tabs too.** Without a background of your own, the tab and filter bars and the assistant's header take the dark color, even with **No header**.
- **Widget Studio stops repeating `SELECT 1`.** A styling or layout edit no longer stalls on connectivity checks in the Thinking panel.

## 1.14.0 — 2026-10-05

### Added

- **A welcome for first-time visitors.** New people see five ways in, from asking the assistant to building an agent; **Resources → Getting Started** brings it back.
- **Links say what they open.** A global view's link is its name, like `#/app/supply-hub/inventory`, and keeps working after a rename; personal views add a code after the name.
- **Drop the header on a view of its own.** In **Settings → Opening**, choose **No header** for a page that has its own; **Copy link** and **Edit** move to the bottom left.
- **Share a view as a page of its own.** In **Settings → Opening**, choose **On its own**: its link opens just that view, with your title and logo; **Preview** shows it.
- **Choose a view's agent in its settings.** **Settings → Assistant** picks the agent the view opens with; **No agent** leaves the view without an assistant.
- **Views can have tabs.** **Add tab** in the top right asks what to call both tabs; double-click a tab or press F2 to rename it, drag to reorder.
- **Make a tab a full page.** Choose **Full page** when adding a tab, then drag one widget onto it to fill the whole tab, edge to edge.
- **Build a page in Widget Studio.** Choose **Page** above the preview to build a whole-tab landing page, previewed at full width; the library marks it **PAGE**.
- **Widgets can open tabs and the assistant.** Ask Widget Studio for tiles that go to each tab, or an **Ask** button that types a question for you to send.
- **Choose where a widget's links go.** A widget's gear lists its named links; point each at a tab of your view or a web address. On a full page, the gear is in the toolbar at the top right.
- **Move between tabs with the keyboard.** Tab to the tab bar, then use the arrow keys, Enter to open a tab and F2 to rename it.
- **Give a view its own filters.** In **Settings → Filters**, add dropdowns above the widgets; each person comes back to the choice they last made.
- **Tabs down the side.** In **Settings → Look**, choose **Down the side** to list a view's tabs on the left.
- **Every view setting explains itself.** Hover the **?** beside a field in a view's **Settings** to see what it does.
- **Give a view its own look.** **Settings → Look** sets its colors, font, background and cards, down to **No title**, and **Suggest** fills them in from a description.
- **The assistant matches the view.** The assistant panel takes the view's colors, font and background from **Settings → Look**, or Command Center's when it has none.
- **Paste a screenshot to attach it.** In the assistant and Widget Studio, paste an image into the message box instead of saving a file and clicking the paperclip.
- **More ways to style a view.** **Settings → Look** adds a dark **Header**, card titles in a colored bar, and **Spacing** between cards.
- **Pin an agent to one tab.** On a view with tabs, the pin beside the agent picker offers **This tab** or **Every tab**.
- **Promoting a view checks the target first.** View Promotion's confirmation lists widgets and pinned agents the target lacks, and can promote the missing widgets along with it.
- **Remove a global view.** **Remove** on **View Promotion** archives it for everyone; **Archived** lists it, where you can **Restore** it or **Delete permanently**.
- **Widgets can tell when rows were left out.** Query results now say if they were cut short, and a widget can ask for more than the default 500 rows.

### Changed

- **A view with a background reads as one surface.** Its tabs and filters sit on the background instead of white bands, and text on a dark one turns light.
- **A way back from Preview.** A view opened with **Preview** is labelled as one and has **Back to editing**, which returns you to the same tab.
- **The assistant lines up with the page.** Its header is now one row, as tall as the header beside it; the widget count moved under the message box.
- **Tidier read-only cards.** On a locked or shared view, cards drop the drag dots and version; on its own they drop the widget link too.
- **Removing asks first, in the app.** Deleting a tab with widgets, replacing a page's widget or taking it off now confirms in Command Center's own dialog.
- **Tidier view history.** Changes to a personal view within five minutes of each other are saved as one version.
- **Your browser's address is a share link.** Copy it, or use **Share**; links copied before this release still open the same view.
- **Filters belong to their view.** A choice one widget passes to others applies across that view's tabs, and another view starts fresh.
- **Widget Studio picks where to search and sort by data size.** About 10 MB or less is fetched once and worked on in the browser; anything larger is paged and filtered in SQL.
- **Runs on Python 3.13.** The server moved up from Python 3.11, and every deploy installs exactly the library versions it was tested with.
- **Comes back after platform maintenance.** When Databricks restarts the app on its own, it starts the same way a deploy does.

### Fixed

- **Role mappings no longer fail to search groups.** In **Admin Panel → Role Mappings**, type the group or user name exactly as it appears in Databricks, capitals included.
- **Lock and Share stay on views.** They no longer show on the Admin Panel, User Guide and other pages.
- **A card's settings keep its version.** Saving a widget's settings no longer drops the version it was pinned to.
- **Big screenshots attach.** Full-resolution screenshots and other large images are scaled down before the model sees them, instead of failing with an error.
- **A file still being read waits for your next message.** In Widget Studio, pressing Send before an attachment finishes reading no longer drops it.
- **Agent Studio says when a draft didn't arrive.** If the reply describes an agent but its draft was cut off or unreadable, a note says so instead of leaving the editor silently unchanged.
- **View Promotion shows when each view last changed.** **Last Modified** and the dates in **Preview** were always blank.
- **Quick edits to a view all save.** Two changes made close together could collide, and one would be lost on the next reload.
- **Back, Forward and reload return to Agent Studio, User Guide and Release Notes.** They used to land on a dashboard instead.
- **An empty view says how to start.** The hint to drag widgets from the library now shows on a blank view or tab.

## 1.13.0 — 2026-09-30

### Added

- **Widget Studio watches the widget run.** Failed queries and errors in agent-written code are fixed automatically, and the review sees a screenshot of the preview.
- **Problems panel in Widget Studio.** Under the preview and code, it lists rule checks and what the widget did when it ran; **Fix with agent** sends them.
- **The agent sees real rows.** **Test & Extract Schema** now shows a few sample rows and real column types, and the agent is given both.

### Changed

- **Data source tests run as you.** SQL and Databricks API tests use your own permissions; a statement that changes data is not run.
- **External APIs are tested from your browser,** the same way the widget will call them.
- **Faster quick checks in Widget Studio.** The helper model now defaults to `system.ai.gpt-6-luna`; change it under Admin Panel → Settings.
- **Widget Studio acts on your request as you wrote it.** It's no longer reworded by a smaller model first, which could change what you asked for, and each turn starts a couple of seconds sooner.
- **Planned widget steps can look at your data.** Each step of a large request can check tables and run its own SQL before writing code.

### Fixed

- **Stop and progress in Widget Studio are reliable.** Stopping a generation always takes effect, and progress no longer stalls between updates.
- **Agent Studio keeps working when you change its model.** A draft no longer fails because the new model refuses a setting; the setting is dropped and the draft carries on.

## 1.12.1 — 2026-09-29

### Changed

- **No more confirmation popup on widget actions.** Submit, Run and Sync buttons act immediately; each action is still recorded in **Action Logs**.
- **Simpler About page.** Company details and the copyright line were removed.

## 1.12.0 — 2026-09-29

### Added

- **Promote from Widget Studio.** **Promote** in the studio header moves the widget Dev → Test → Prod, rolls back, and certifies, without visiting the Admin Panel.
- **Stop the agent.** A red Stop button replaces Send while the assistant, Widget Studio or Agent Studio is working; pressing Enter never stops it.
- **Charts in the assistant.** The assistant and Agent Studio agents can draw charts in the chat from the data they retrieved, and export them as PNG or SVG.

### Changed

- **Studio buttons are grouped by what they act on.** Only chat controls sit above the chat; Save, Import, Export, Promote and close are on the right with the widget or agent.
- **Agent Studio shows unsaved changes.** New agent and Open ask before discarding them; **Save** confirms inline; **Delete agent** moved to the Settings tab.
- **Agent Studio's New is two buttons.** **New conversation** above the chat keeps your draft; **New agent** on the right starts over.
- **Chat only shows this app's own images.** An image from another site appears as a placeholder, so an answer can't send your data elsewhere by displaying one.
- **Shorter release notes.** Earlier entries on this page were condensed.

### Fixed

- **Widget Promotion shows each environment's current version,** not its oldest, and Preview shows the code again.
- **Promoting after a rollback no longer fails,** and a Test version with the same number as Dev's is no longer mistaken for the same widget.
- **View Promotion no longer skips a view as "Already up to date"** just because the target has a version with the same number; it now copies whenever the layout differs.
- **Widget version history respects domain access.** Reading a widget's past versions or code now needs access to its domain in that environment.

## 1.11.1 — 2026-09-24

### Fixed

- **Genie answers no longer go missing in the studios.** Widget Studio and Agent Studio pick up slow Genie answers instead of reporting "did not finish", with a link to open them in Databricks.

## 1.11.0 — 2026-09-24

### Added

- **Move everything to another app.** Admin Panel → **Data Migration** (global admins) exports widgets, views, agents and settings, and imports another app's snapshot. **Preview** first; **Merge** adds what's missing, **Replace** makes an exact copy.
- **Widget Studio can look at your data.** Before writing a widget it can run read-only SQL and ask Genie, as you; lookups show under **Thinking**.
- **Agent Studio researches while it drafts.** It can run read-only SQL and ask Genie, so drafted prompts describe your real data.

### Changed

- **Role mappings pick real groups and domains.** Admin Panel → Role Mappings searches Databricks groups as you type, rejects names nobody holds (including wrong capitals), and flags deleted domains.
- **Create Global View lists your real domains** — the ones you can edit.
- **Categories & Domains catch near-duplicates.** Adding `logistics` when `Logistics` exists is refused.
- **Settings flags broken JSON as you type** in the model-parameter overrides box.
- **The Genie and SQL switches cover the studios.** In Admin Panel → Settings they also turn off Widget Studio and Agent Studio research.

## 1.10.1 — 2026-08-24

### Added

- **Action Logs show who acted.** A searchable **User** column; actions from before this release show a dash.
- **Every approved action gets a request ID.** It shows in the expanded Action Logs row, is searchable, and matches the statement in Databricks query history.
- **Delete all my conversations.** At the bottom of the clock-icon history list; removes every conversation and attachment you own, permanently.
- **Admins can limit what the assistant reaches.** Admin Panel → Settings can switch off Genie, SQL, sending images and PDFs to the model, and sharing what's on screen.
- **Conversation retention.** *Delete conversations after (days)* in Admin Panel → Settings removes untouched chats; the default, 0, keeps them.
- **The assistant says what it is.** A line under the message box notes that answers can be wrong and conversations are saved.

### Changed

- **Widgets load scripts only from approved CDNs** (jsDelivr, code.highcharts.com, unpkg, cdnjs). A widget loading from anywhere else now shows an error; repoint it at jsDelivr.
- **Saving a widget checks its code.** Unsafe calls such as `eval` or `innerHTML`, and addresses other than the app's `/api/` paths and approved CDNs, are refused with the reason.
- **Widgets whose SQL changes data must be marked Executable.** Saving is refused until the toggle is on, so every change goes through the confirmation prompt.
- **The read-only query endpoint is read-only.** `/api/sql/execute-raw` refuses statements that change data; writes go to `/api/sql/execute-write`, which Widget Studio now uses.
- **The browser limits where widgets can send data** — only this app and the approved CDNs. If a widget stops rendering, admins can turn on report-only mode in Admin Panel → Settings.
- **Role and permission checks are on by default.** The demo switch that made every signed-in user a global admin now defaults to off; see the notes below.
- **The API documentation is no longer public.** `/api/docs`, `/api/redoc` and `/api/openapi.json` are served only in local and dev.

### Notes for administrators

- **Check your role mappings before deploying.** A deployment that never created a mapping still grants the `users` group global admin; replace it with your admin group in Admin Panel → Access Management.
- **Agent Studio Python tools run on the server.** Grant authoring rights only to people with secure-development training, and review a tool before giving its agent domain or global visibility.

### Fixed

- **Approved actions never run without an audit record.** If the log can't be saved, the confirmation stays open and nothing executes.
- **Certified-only global views check the latest widget version.** Widgets certified only on an older version, and unregistered custom widgets, are blocked.

## 1.10.0 — 2026-08-24

### Added

- **See Widget Studio's thinking.** Expand **Thinking** for how the agent read your request, its plan, the files it opened and anything it skipped.
- **Send a screenshot of your widget.** **Send screenshot to agent**, under the preview, attaches the widget as it looks to your next message.
- **Attach files in Widget Studio.** The paperclip beside the message box takes spreadsheets, documents and images.
- **Agent settings, on the sliders icon above the chat.** *Conduct review after change* (off) has the agent check and fix new code; *Ask before large builds* (on) lets it ask first.
- **Reviews suggest improvements, briefly.** A review lists only what it would change, then up to three **Worth considering** ideas the agent won't build unless asked.
- **Review suggestions are buttons.** Each chip in the **Do next** row writes its suggestion into the message box without sending.
- **The agent asks before large, vague builds.** It may ask up to three questions; answer them or press **Build it anyway**.
- **A helper model for small jobs.** Global admins can set a **Widget helper model** in Admin Panel → Settings; blank uses the widget generation model.

### Changed

- **Update is now Save, and keeps you in the studio.** Press **Done** when you've finished.
- **Widgets are built for the size of their data.** Testing a SQL source counts its rows; large tables are paged and totalled in SQL, not the browser.
- **Long Widget Studio conversations stay usable.** Older turns are summarised.

### Fixed

- **Bad edits no longer fill widgets with `=======` lines.** A widget already damaged this way repairs itself on your next request.
- **Edits land where they were meant to**, not on the first of several matching lines.
- **The message box resizes to fit its text**, including clicked suggestions and restored drafts, and scrolls at full height.
- **A fixed widget shows as fixed.** The "Render Failed" panel clears once repaired code is ready, and **Try Again** works.
- **Highcharts Maps and other modules load**, including exporting, treemap and heatmap.
- **Repeating render crashes stop after three auto-fix attempts.**
- **No stray widget-clarify marker** after the agent's clarifying questions.
- **Render errors are no longer called compilation errors** in auto-fix messages.

## 1.9.0 — 2026-08-11

### Added

- **Pin an agent to a view.** Press the pin beside an agent in the assistant panel and the view opens with it; shared views too, if you can edit them.
- **Claim a widget you built.** Widgets with no recorded creator offer "Did you build this? Claim it", crediting you on the card and Top creators board.

### Changed

- **Edit any widget in a domain you edit.** The Edit button now shows on colleagues' widgets; deleting is still the creator's.

### Fixed

- **Widget Studio explains itself again** on the newest models, and each plan step says what it did.
- **Big requests finish sooner**, planned in fewer, larger steps around what you asked for.
- **Edits no longer fail with a message about a "list".**
- **Failed queries give a one-line reason** instead of a developer error report.
- **Agent Studio works on Claude Opus 5** — no more "INVALID_PARAMETER_VALUE ... Content in ChatMessage".
- **The app starts much faster and no longer freezes.** A 30-widget test library went from 17 seconds to 1.5.
- **A slow network no longer empties the Widget Library.** The page waits, and says so if widgets can't load.
- **Older widgets can be edited again.** Widgets from before authorship worked belong to nobody, so anyone can edit or delete them.

## 1.8.0 — 2026-08-11

### Added

- **See who built each widget.** Widget Library cards credit their creator; click a name to see everything they've built.
- **A Top creators board.** A Widget Library header button ranks creators by published widgets, usage and placement; using your own doesn't count.

### Fixed

- **Your name is recorded on what you create**, instead of "dev" or "unknown". Widgets published earlier keep their old stamp.
- **Widgets with placeholder owners can be deleted again**, by anyone; your own stay yours whatever your email's capitalisation.
- **Long Widget Studio requests keep to their time limit**, and planning can no longer use up the whole allowance.
- **A failed SQL query says why in the widget**, so you and Widget Studio's auto-fix can act on it.
- **Model parameter overrides accept tuning parameters only**, and name any they refuse.

## 1.7.0 — 2026-08-10

### Added

- **Widget Studio builds big requests in steps.** Each step lands in the editor and History as it finishes; **Stop after this step** ends early.
- **Timeouts and limits are settings.** Admin Panel → Settings controls chat and studio limits, including Widget Studio's timeout; work already applied is kept if time runs out.

### Fixed

- **Changing the model no longer breaks Widget Studio.** Name any extra parameters a model needs under **Model parameter overrides** in Settings.
- **Queries on columns with spaces work.** The agents now quote names like `Ship Date` in backticks.
- **A failed query says so** instead of showing an empty widget, and Widget Studio fixes it on retry.

## 1.6.0 — 2026-08-04

### Added

- **History in Widget Studio.** **History**, next to Reload, lists every agent turn, import, Reset, your edits and published versions; **Restore** loads one without publishing.

### Fixed

- **Asking for a change no longer erases the rest of your widget.** You no longer need to ask the agent to "merge" changes.

## 1.5.0 — 2026-07-30

### Added

- **Attach files to the assistant.** Use the paperclip or drag a file in: spreadsheets up to 25 MB, PDFs, Word, JSON, text and images, five per conversation.
- **Conversations are saved.** The clock icon lists your 50 most recent to reopen, rename or delete; the speech-bubble icon starts a new one.

### Fixed

- **The assistant remembers its own answers**, so follow-up questions work.
- **Admin Panel → Settings keeps what you type** while the page finishes loading.
- **"Thinking" holds only thinking.** Answers no longer appear twice.
- **Attaching a file or starting a chat as the panel opens** lands in the right conversation.

### Changed

- **Pages load several times faster.** Permission and group changes can take up to five minutes to apply.
- **Switching agents starts a new conversation.** The previous one stays in the history list.

## 1.4.0 — 2026-07-29

### Added

- **Model settings in the Admin Panel.** Global admins pick the assistant, Widget Studio and Agent Studio models, and chat limits, under **Settings** — no redeploy.
- **Reload button in Widget Studio.** Re-runs the widget without changing its code.
- **Release notes in the app**, under Resources in the sidebar.
- **Syntax highlighting and line numbers** in the Widget Studio, SQL and Agent Studio Python editors; Tab indents.
- **Ask the assistant about the Command Center.** Every agent answers questions about the app from its documentation.
- **Widget Studio fills in the Configuration tab**, proposing name, description, category, domain and size without overwriting yours.

### Changed

- **The browser tab says "Command Center"**, plus the environment outside prod, e.g. "Command Center - Dev".
- **Longer assistant answers.** The ceiling rose from 4,000 to 16,000 tokens; admins can change it in Admin → Settings.
- **Agent Studio's Model field is a searchable list** of your workspace's models; blank uses the deployment default.
- **Widget Studio edits code in place**, so complex widgets no longer fail with truncated code.

### Fixed

- **Categories and domains no longer come up empty** when loading fails; you get an error and a retry.
- **Faster, more reliable page loads.**

---

Releases before this page existed are in the git history.

# Runfacet user guide

[Set up Runfacet](../README.md#run-locally)

## Open a workspace

Use **Open workspace** to choose a source. After the first successful open, **Recent workspaces** lists the most recent 20 sources plus pinned projects and the startup project. Filter by name or path, use the arrow keys to move through results, and press Enter to reopen one. Use the pin icon to keep a project at the top.

To skip the picker at startup, choose **… → Open on launch** beside a local checkout. **Cmd/Ctrl+O** brings the picker back so you can switch projects or turn this off. If the checkout moves, Runfacet shows the picker again. **Remove from history** forgets the shortcut and its startup preference while keeping the files and chats.

| Source | What opens |
| --- | --- |
| Local folder | The working tree, including uncommitted changes. Choose the repository root or a folder inside it. |
| Remote Git | An isolated snapshot of the default branch from an HTTPS or SSH Git URL. Private remotes use your existing Git authentication. |
| Pull request | A GitHub PR head and its merge-base diff. The GitHub CLI can supply metadata for private PRs if signed in. Git access to the repository is also required. |

You can also run `npm start -- /path/to/checkout` to open a checkout directly. Set `RUNFACET_CODEX` to the executable path if the desktop process cannot find your Codex CLI.

## Explore a workspace

Runfacet indexes the checkout in the background when you open it. Choose **Project overview** in the sidebar to explore all files, or **System map** to return to the active map or run. In **Investigation**, type a question or choose a suggested question to send it immediately. A published map opens alongside the conversation. Use **Recent maps** to revisit a path. The branch button opens the Git diff.

- **Codex** streams a read-only investigation using the selected checkout. Ask it how an operation works or what a PR changes.
- **System map** shows source-backed components, relationships, and nested paths. Select a connection to read what passes through it. Reopen any map from chat or the map history for that workspace window.
- **Evidence** highlights the cited lines, shows Git changes, and steps through imported execution traces.
- **App preview** connects to a loopback development URL. Enable **Record events** to capture clicks, form change metadata, and same-origin HTTP request metadata. Select an event and use **Trace this event in code** to ask Codex for a source-inferred path.

## Preview a local app

Open **App preview** and enter a port such as `3000`, a loopback host and port, or a full local HTTP or HTTPS URL. Use **Run backend** to [launch a Node server from the checkout](#follow-a-request-through-nodejs-and-the-database). You can cancel a pending connection or retry if your server goes offline.

- **Navigate.** Use the address bar, back, forward and reload to test routes. Same-origin navigation keeps the session. Switching servers starts a fresh preview session. Stop a launched backend before switching servers.
- **Check layouts.** Choose phone, tablet, desktop or a custom viewport from 240 to 2,560 CSS pixels per side. Rotate it or choose **Fit to panel** to fill the available space. Fixed sizes scale down to fit, including when detached. These controls change layout dimensions and leave touch input and the user agent unchanged.
- **Investigate.** Choose **Watch functions** to open the live System map alongside the app. **Record events** captures clicks, changes and same-origin request metadata independently. Open the activity drawer to search events, filter for errors or network traffic, and select an event for inspection in Evidence.
- **Review a run.** Open **Runs** in the drawer. Select a run to inspect it, or use its replay button to play, scrub or step through the recorded checkpoints. Steps without checkpoints show their recorded details. Replay does not resubmit actions. **Return to live app** brings back the connected page.

## Explore the system map

Press **Cmd/Ctrl+2**. A new checkout starts with **Project overview**. Runfacet rebuilds the overview each time the workspace opens and keeps it at the top of **Recent maps**. If you previously selected a saved map or run, you can continue there while indexing finishes. Use **Refresh project** after changing files on disk.

- **Project overview** includes tracked and unignored working files across the checkout, including separate entry points, tests and files with no imports. Larger projects open as folders and named ranges. Each bar shows the mix of file types. Open a folder with its chevron and go back with the breadcrumbs. Press **/** to find a file across all levels.
- **Connections** point from an importing file to its dependency. Select a numbered arrow between groups to see the underlying file connections and their source lines. Select a file and choose **Isolate connections** to see direct importers and dependencies across folders. Use **Full map** to exit.
- **Project coverage** opens from the import count. The scanner reads UTF-8 text up to 512 KB per file locally, without running the checkout. It skips binary files, symlinks, restricted paths, `node_modules` and unreadable files. Other languages are searchable, with import analysis limited to JavaScript and TypeScript. A syntax error leaves a file visible with a warning.
- **Static imports** follow literal imports, type imports, re-exports, `require()` and dynamic `import()` calls. The resolver checks relative paths and directly declared `paths` and `baseUrl` in the nearest `tsconfig.json` or `jsconfig.json`. When both `rootDir` and `outDir` are explicit it can infer the source of a missing build output. These links are labeled. Inherited settings, external packages, computed names and custom bundler rules are outside this resolver.
- **Map from file** or **+** creates a smaller, saved JS or TS import graph. This view follows up to 40 files and 80 links. The project overview has no such cutoff. Use **Map options → Refresh imports** to update a focused graph.
- **Source inferred** maps describe relationships that Codex identified in code. Open a subsystem using its layers badge. Use the breadcrumbs to go back, or choose **Map options → Show all levels**.
- **Run maps** follow steps in the order supplied by the trace producer. The header shows the supplied provenance. Use the slider, playback controls or **Events & steps** to move through a run. Select a step to inspect the recorded branch and changes, then open its payload or source. An imported trace can contain up to 300 steps.

Select a card or arrow to inspect it. Click a filename and line number to open Evidence. **Trace path** lets you choose a destination on the canvas or in search. Runfacet follows the shortest directed path between files, even across groups. Folder summaries never count as steps in a path. Use the previous and next controls to inspect each step. **Map options → Copy visible map** copies a plain-text summary of the current scope or path, including citations. It omits source code, step payloads and state snapshots.

Drag the background or scroll to pan. Pinch or use Cmd/Ctrl+scroll to zoom. Drag the minimap to navigate a large diagram. Drag a card to move it. **Map options** includes automatic, horizontal and vertical arrangements and a layout reset. Click the map title for searchable history. Focused maps and runs are saved per checkout and revision. Zoom and manual positions last for the current window session.

In the map, press **/** to search all levels, **F** to fit, **0** for actual size and **?** for controls. Use arrow keys on a focused card and Enter to inspect it. Escape backs out of the current selection.

### Explore functions and calls

Double-click a JavaScript or TypeScript file, click its **ƒ** count, or select **View functions** in the inspector. You can also open the function map from the code header in Evidence. Runfacet displays the import graph first, then resolves calls in the background. If you start in a focused import map, opening a file’s functions takes you into the project overview so callers from other entry points are included.

- Open the function count above the canvas for a searchable outline. Press **/** to search the entire project by function name or file. The outline includes function declarations, arrows, expressions, methods, constructors and nested callbacks. **Module scope** represents calls made outside a function.
- Violet cards are local to the file. **Across files** shows connected functions from other files as teal cards with dashed borders. Toggle **Callbacks** to reduce clutter. Large files show 16 local and up to eight external cards per page. Use the arrows to move between pages.
- Arrows point from caller to callee. A loop marks recursion. Select a function to see its signature, source, **Called by** and **Calls**. Click the neighboring name to open the function or its line number to inspect the call. A number on an arrow opens repeated call sites.
- **Focus calls** isolates a function and its direct connections across the project. **Trace path** follows the shortest chain of resolved calls to a reachable destination. Use the back button above the canvas to return to the previous file. **Project overview** returns to the folder map.

**Static calls** show what TypeScript can resolve against the indexed source. Dynamic targets, external dependencies, callback registration and runtime dispatch can leave gaps. A call edge alone does not prove that code ran. Use a recorded run to inspect what actually executed.

### Watch functions as they run

Connect a local app in **App preview** and choose **Watch functions**. The system map opens alongside the app. Click a control to start a fresh view. Cards pulse as Runfacet observes matching functions. Card titles use readable names such as **Submit reservation**. Hover to see the full identifier and file location. Search accepts both the displayed title and the code name.

- Teal cards count browser execution hits. Chromium supplies batches about every 150 ms, so async resumptions and background work can appear. The click label marks the observation window. Solid arrows show static calls. The counters cannot establish exact order or prove which click caused an invocation.
- Violet cards show [steps reported by the app](tracing.md) that cite a location inside a single identifiable function. These are separate from browser hits and automatic backend observations.
- Click a card or arrow to pause the display and inspect source. **Resume** follows new activity. **Explore function** leaves live mode and opens that function's file map. The canvas fits up to 12 recent functions at once. Click the function count or press **/** to browse up to 1,500 matches per view.
- Browser matching covers same-origin scripts in the preview's main frame. Run unmodified project JavaScript or use inline source maps with embedded original sources for transformed JavaScript and TypeScript. External maps, workers, dependencies, oversized scripts and ambiguous matches are skipped. Refresh the project map after changing code, then reload the app.
- Watching attaches the browser profiler and can slow the preview. **Stop watching** releases it. Watch data stays in memory. Enable **Record events** separately to keep runs and review their steps.

### Follow a request through Node.js and the database

Open **App preview → Run backend** in a trusted local checkout. Select a JavaScript or TypeScript HTTP server entry file and choose **Start backend**. Runfacet starts the process from the checkout root, detects its local HTTP port, opens the app and turns on live functions. If a frontend is already connected, leave **Keep connected frontend** on to trace its direct requests to the launched API on a different loopback port.

**Try it here.** Open this checkout and select [examples/order-desk/server.mjs](../examples/order-desk/server.mjs). Click **Place order** to see the browser submit an order, the server check stock, SQLite run a transaction and the browser receive 201. This example uses an in-memory database. Restock or restart the backend to reset availability.

- **Read the map.** Teal cards are browser functions. Blue cards count actual Node function entries in the request context. The gold database card counts driver operations. Dashed arrows show an observed HTTP handoff or a database call with a matching source frame. A missing browser stack or ambiguous server frame leaves the link blank.
- **Inspect a request.** Click the request bar or database card for the browser initiator, ordered server entries, database operations and durations, and response status. Use the request picker when one action sends multiple requests. Click an entry to inspect its source. Browser round-trip time and server time use independent clocks.
- **Replay safely.** The play button beside the request bar steps through observed events at reading speed. Pause and move in either direction. Replay never resends requests or repeats database writes. The map keeps up to 24 requests per observation window and up to 256 server entries and driver operations per request.
- **Stop.** **Stop watching** stops collecting live activity. **Stop backend**, disconnecting the preview, refreshing the project map or closing the workspace stops the launched server. A separately connected frontend stays open when you use **Stop backend**.

Use Node 24 or newer for backend tracing in development. The entry must run directly in Node with its dependencies already installed. Runfacet installs temporary in-memory probes for matching indexed modules and uses a per-request ID and async context to correlate activity. It never edits your files. Only launch code you trust. The process runs with your permissions and environment, and your application can write to real databases.

The first local Node HTTP listener in the launched process is supported. A URL alone provides browser coverage. Existing server processes, other runtimes, proxied requests, workers and downstream services need their own tracing. Database observation covers built-in SQLite, supported CommonJS loads of better-sqlite3 and standard pg client queries. The map shows driver calls, including iterator creation, and omits SQL text, bound values and rows. Optional [trace reports](tracing.md) can add application-specific evidence.

## Inspect evidence

Open **Evidence** with Cmd/Ctrl+3, or open a citation from the map or chat. The list on the left follows the current view. In a narrow pane, click the list name under the tabs to expand it. Type to filter, then press Enter to open the first result.

- **Code** searches indexed filenames, function names and paths. Use the folder button for another file in this checkout. With the viewer focused, press Cmd/Ctrl+F to search the file or enter a line number such as `:42`. Enter and Shift+Enter move between matching lines. The target button returns to the cited range, and Copy copies those lines.
- **Requests** shows the current interaction from **Run backend**. In the map’s request flow, choose **Open in Evidence**. Filter by server or database, then click a function or a database call with a known owner to open its source. This pauses observation. Use **Back to requests** and **Resume** when ready. A new click replaces the live sample. Server offsets, driver durations and browser round trips use separate measurements. Raw SQL, parameters and response bodies are excluded.
- **Run** lets you pick a saved run, browse captured events, scrub steps or play through them. **Payload** shows searchable trees and raw JSON for values the trace supplied. **Changes** groups before-and-after values by record. Select **Entire run** to search changes across steps and click a step to return to it. Each group displays up to 100 differences.
- **Compare** aligns two completed runs. Swap runs, jump between branch or path differences, and inspect the selected step’s field differences and final state. Matching paths can still have different values.
- **Git diff** lists changed files, offers previous and next hunk controls, and links new-side line numbers to Code. Untracked files open as source previews. Use Refresh after editing the checkout.

## Work with chats

Use **New chat** to start a separate investigation in this checkout. **Search chats** looks through titles, drafts, prompts and replies. Open the **Archived** tab to find archived conversations. Use the chat menu to rename, pin, archive, restore or delete a chat, or to copy the transcript as Markdown. Reopening a workspace restores the last conversation you were viewing when it closed, provided that conversation is saved and unarchived.

Use the pencil on a sent message to edit it inline. **Save and send** asks again in the same chat, using the preceding conversation and your current model settings. The arrows below the message switch between versions, including the later replies that belong to each one. Your composer draft stays separate. Switching versions changes the conversation only. Files and experiments remain as they are. Use **Fork from here** on a reply when you want a separate chat.

- Choose the **model** and **reasoning effort** beside Send. Runfacet asks the signed-in Codex CLI for the available options. Selections apply to the next message. A new chat inherits the current selection.
- Type **@** to search checkout files. Use **+** or drop local files and folders on the composer to reference them. The composer inserts Markdown links, and citations open in Evidence. **+** also offers Markdown preview and selected source lines when available.
- Type **/** for commands. Choose a prompt starter such as **/map**, **/trace**, **/diff** or **/compare**, then edit it before sending. **/experiment** switches the destination to a separate checkout.
- Each workspace runs one turn at a time. Queue up to ten follow-ups in the running chat. Stop, failure, leaving the chat until a turn finishes, or restarting Runfacet pauses outstanding follow-ups. Move a paused item to the composer to review and send it.
- Expand the activity line for notes, commands and exit codes. Use reply actions to quote, copy, fork or ask again. A context percentage appears when the CLI reports usage.

See the [chat design notes](chat-design.md) for the interaction references and implementation decisions.

Use the top-right side panel button to split a focused view. **All panels** shows the map, conversation, evidence, and app preview together. Drag the dividers to resize, or double-click to reset. Each panel can expand or detach into a separate window. The appearance control at the bottom of the sidebar defaults to System and remembers your choice across windows.

| Shortcut | Action |
| --- | --- |
| Cmd/Ctrl+B | Show or hide the sidebar |
| Cmd/Ctrl+1–5 | Switch to Investigation, System map, Evidence, App preview, or All panels |
| Cmd/Ctrl+O | Open the workspace picker |
| Cmd/Ctrl+N | Start a chat |
| Cmd/Ctrl+K | Search chats in the workspace |
| Cmd/Ctrl+F | Search the active map or chat |
| Cmd/Ctrl+Shift+M or E | Choose a model or reasoning effort |
| Enter or Cmd/Ctrl+Enter | Send or queue a message |
| Shift+Enter | Insert a line break |
| Up / Down in an empty composer | Recall earlier prompts |
| Up / Down, Enter or Tab, Esc | Navigate, select or dismiss a completion |

## Test in an isolated checkout

Choose **New experiment** in the composer and describe the behavior Codex should test. Runfacet opens a separate Git checkout in its own window, rooted at the current committed revision or imported PR head. The experiment’s Codex session can edit that checkout and run local tests. Its shell commands run with network access disabled. Expand the activity line in chat to see commands and their exit codes. Open **Experiment changes** in Evidence to compare the result with the original revision.

The checkout excludes uncommitted edits and untracked files from the original. Runfacet keeps experiments on your machine and lists them under **Saved experiments** in the workspace picker. Use **Show experiment folder** to open the checkout in your file manager. If the project needs dependencies or a development server, set them up from that folder and attach the local URL in App Preview.

## Create a browser sandbox

A sandbox is a small local application that runs the operation against disposable data. For an existing project, reuse its UI and business rules where possible. Seed the smallest dataset that exercises the operation, then replace external writes with a test database or in-memory adapter. Add trace steps at the important boundaries, such as input validation, a business decision, and a state change.

Try the [inventory example](../examples/browser-sandbox/) from the Runfacet checkout:

1. Run `npm run sandbox:example` and open the Runfacet checkout as a local workspace.
2. Paste the printed loopback URL into **App preview**, click **Connect**, then enable **Watch functions** and **Record events**.
3. Reserve 2 units, then try 9. The first request updates the seeded stock and the second gets rejected. **Reset stock** restores the fixture.
4. For a controlled comparison, click **Run 2 and 9 from the same seed**. Open **Compare runs** in App Preview. The comparison selects the stock decision, where the results diverge.
5. Open a run from **Events & steps** on the system map and press **Play**. Use **Code**, **Payload**, or **Changes** in Evidence to follow that view through playback. Step through its payload, source, and recorded screen checkpoints. The live app stays at its current state.

To adapt the example, replace the sample screen and reservation function with a development entry point for one of your project's operations. Keep trace source paths relative to the checkout that Runfacet has open.

If you use an agent to scaffold a project sandbox, give it one concrete operation and two cases. For example, ask it to reuse the existing reservation screen and service, seed one item with six units, replace storage with an in-memory adapter, and export traces for an accepted reservation and a rejected one.

## Bring runtime evidence

Instrumented preview apps can emit traces through the local browser bridge. The viewer also accepts JSON files through **Evidence → Import trace**. [Instrument a sandbox or test](tracing.md). Trace provenance is supplied by the producer. The example is hypothetical and uses synthetic values.

```json
{
  "version": 1,
  "title": "Order submission",
  "provenance": "hypothetical",
  "steps": [
    {
      "label": "Reserve inventory",
      "input": { "sku": "SAMPLE-01", "quantity": 1 },
      "output": { "accepted": true },
      "before": { "available": 4 },
      "after": { "available": 3 }
    }
  ]
}
```

A trace step may include a source reference with a repository-relative `path` and inclusive `start` and `end` line numbers. If present, the revision must match the workspace revision. A cited step highlights map nodes whose source intervals overlap. Before and after values render as field-level differences.

The preview observes browser interactions and HTTP status metadata. With **Watch functions** enabled, it also matches local browser script coverage to the project index. To inspect function arguments, response bodies or before-and-after database values, supply explicit trace evidence such as a trace from a test runner. Runfacet never installs project dependencies. Starting a backend requires a trusted local checkout and an explicit launch.

## Local data

Runfacet saves recent checkout paths and normalized remote or pull request URLs in a local, unencrypted history file. Reopening a remote source fetches the current revision, which may have different chats and maps. Experiments have their own list.

Imported checkouts are created under Electron's Runfacet user data directory and cleaned up on workspace close or normal exit. Focused maps, completed runs, and the selected comparison are stored locally per checkout and revision. The project overview stays in memory until the workspace closes. Runfacet saves chats under the app’s user data directory in local JSON files, including previous message versions, drafts, queued prompts, replies, command summaries and model settings. These files are unencrypted. Local history follows the checkout path across commits. Remote snapshots and PRs use their imported revision, and each experiment has its own history. Deleting a chat does not remove independently saved maps, runs or experiments.

Codex threads are ephemeral. When a live thread is unavailable, the next question includes up to 60,000 characters of recent conversation text from that chat. Earlier messages remain readable in Runfacet. Chats from versions that never saved transcripts cannot be reconstructed. Browser event metadata stays in the workspace session. The preview does not collect field values, request bodies, cookies, or response bodies. Codex uses the locally signed-in CLI and sends the question and relevant repository context through that account. The browser event action passes route and event metadata when explicitly invoked.

App preview remembers up to four manually connected origins per workspace on this device. Recent connections omit paths, queries and fragments. Use **Clear history** on the connection screen to remove them. **Copy preview URL** copies the full current URL. **Save screenshot** writes the visible app to a PNG you choose, including any sensitive content on screen.

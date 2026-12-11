# Runfacet

Runfacet is a desktop workspace for exploring how software runs. Open a Git checkout, ask Codex about an operation, follow the source-backed map, and inspect the relevant lines and execution evidence.

## Run locally

Requires Node.js 22.12 or later and Git. Install the [Codex CLI](https://developers.openai.com/codex/cli/) and run [codex login](https://developers.openai.com/codex/auth/) with ChatGPT to use the chat and map tools.

```sh
npm ci
npm start
```

Use **Open workspace** to choose a source.

| Source | What opens |
| --- | --- |
| Local folder | The working tree, including uncommitted changes. Choose the repository root or a folder inside it. |
| Remote Git | An isolated snapshot of the default branch from an HTTPS or SSH Git URL. Private remotes use your existing Git authentication. |
| Pull request | A GitHub PR head and its merge-base diff. The GitHub CLI can supply metadata for private PRs if signed in. Git access to the repository is also required. |

You can also run `npm start -- /path/to/checkout` to open a checkout directly. Set `RUNFACET_CODEX` to the executable path if the desktop process cannot find your Codex CLI.

## Explore a workspace

- **Codex** streams a read-only investigation using the selected checkout. Ask it how an operation works or what a PR changes.
- **System map** shows source-backed components, relationships, and nested paths. Select a connection to read what passes through it. Reopen any map from chat or the map history for that workspace window.
- **Evidence** highlights the cited lines, shows Git changes, and steps through imported execution traces.
- **App preview** connects to a loopback development URL. Enable **Record events** to capture clicks, form change metadata, and same-origin HTTP request metadata. Select an event and use **Trace this event in code** to ask Codex for a source-inferred path.

Prompts and replies support Markdown. Use the composer’s Markdown icon to preview your prompt and the paperclip to insert a reference from the checkout. File and folder chips open in Evidence. Code blocks and messages have copy controls. Press **Cmd/Ctrl+Enter** to send.

Each dock can detach into its own native window and return to the workspace. The center dividers resize the dock grid. **Appearance** applies Light, Dark, or System across all Runfacet windows and remembers the choice.

## Test in an isolated checkout

Choose **New experiment** in the composer and describe the behavior Codex should test. Runfacet opens a separate Git checkout in its own window, rooted at the current committed revision or imported PR head. The experiment’s Codex session can edit that checkout and run local tests. Its shell commands run with network access disabled. Expand **Activity** in chat to see commands and their exit codes. Open **Experiment changes** in Evidence to compare the result with the original revision.

The checkout excludes uncommitted edits and untracked files from the original. Runfacet keeps experiments on your machine and lists them under **Saved experiments** in the workspace picker. Use **Show experiment folder** to open the checkout in your file manager. If the project needs dependencies or a development server, set them up from that folder and attach the local URL in App Preview.

## Create a browser sandbox

A sandbox is a small local application that runs the operation against disposable data. For an existing project, reuse its UI and business rules where possible. Seed the smallest dataset that exercises the operation, then replace external writes with a test database or in-memory adapter. Add trace steps at the important boundaries, such as input validation, a business decision, and a state change.

Try the [inventory example](examples/browser-sandbox/) from the Runfacet checkout:

1. Run `npm run sandbox:example` and open the Runfacet checkout as a local workspace.
2. Paste the printed loopback URL into **App preview**, click **Connect**, then enable **Record events**.
3. Reserve 2 units, then try 9. The first request updates the seeded stock and the second gets rejected. **Reset stock** restores the fixture.
4. For a controlled comparison, click **Run 2 and 9 from the same seed**. Open **Compare runs** in App Preview. The comparison selects the stock decision, where the results diverge.
5. Open a run in **Run evidence** and press **Play**. Step through its payload, source, and recorded screen checkpoints. The live app stays at its current state.

To adapt the example, replace the sample screen and reservation function with a development entry point for one of your project's operations. Keep trace source paths relative to the checkout that Runfacet has open.

If you use an agent to scaffold a project sandbox, give it one concrete operation and two cases. For example, ask it to reuse the existing reservation screen and service, seed one item with six units, replace storage with an in-memory adapter, and export traces for an accepted reservation and a rejected one.

## Bring runtime evidence

Instrumented preview apps can emit traces through the local browser bridge. The viewer also accepts JSON files through **Evidence → Import trace**. [Instrument a sandbox or test](docs/tracing.md). Trace provenance is supplied by the producer. The example is hypothetical and uses synthetic values.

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

The preview observes browser interactions and HTTP status metadata. Function arguments, response bodies, database changes, and server execution require application instrumentation, such as a trace produced by a test runner. Runfacet does not start imported projects or install their dependencies.

## Local data

Imported checkouts are created under Electron's Runfacet user data directory and cleaned up on workspace close or normal exit. Maps, completed runs, and the selected comparison are stored locally per checkout and revision. Chat and browser event metadata live in the workspace session. The preview does not collect field values, request bodies, cookies, or response bodies. Codex uses the locally signed-in CLI and sends the question and relevant repository context through that account. The browser event action passes route and event metadata when explicitly invoked.

Run tests with `npm test`.

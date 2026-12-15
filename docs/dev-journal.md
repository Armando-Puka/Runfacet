# Runfacet dev journal

## System map

The map now has three entry points. A local parser follows relative JavaScript and TypeScript imports from an entry file. A Codex investigation can publish a source-backed diagram with nested components. A recorded or imported trace follows the producer's step order. The header identifies the source of each diagram so readers can tell which paths describe a specific run.

The canvas takes its navigation cues from the [React Flow viewport](https://reactflow.dev/learn/concepts/the-viewport) and [minimap](https://reactflow.dev/api-reference/components/minimap). [Structurizr's diagram navigation](https://docs.structurizr.com/ui/diagrams/navigation) informed the subsystem controls. [Datadog's service map](https://docs.datadoghq.com/tracing/services/services_map/) informed the distinction between a direct neighborhood and the complete graph. The implementation uses Runfacet's own DOM and SVG renderer.

The layout groups dependencies by depth, orders branches by their neighbors and folds linear runs into connected rows. The inspector preserves the orientation when it opens. The router handles direct links without a grid search and uses obstacle-aware routing for branches and cycles. Path search uses directed edges. A parent-child relationship describes grouping and does not establish a call between nodes.

Validation used Runfacet's own entry point, a scripted Codex map with a nested subsystem, a real reservation in the bundled sandbox and a 300-step synthetic import. The live test followed the stock decision to its cited source, checked the inventory change from six to four, searched in a detached map and verified that the native app preview returns after closing a dialog.

## Live run tracing

T3 Code uses Lucide for its UI icons. Runfacet uses the vanilla Lucide package so the desktop UI can share that vocabulary without adding a frontend framework.

The first end-to-end case uses the inventory sandbox. Run a reservation of 2 and one of 9 against independent copies of the six-unit seed. The accepted run changes its copy from 6 to 4. The rejected run stays at 6. The comparison should identify the stock check as the branch that diverges.

The preview provides a small opt-in trace bridge to the attached local app. It correlates explicit trace packets with the browser action. The app supplies the operation, step keys, branch, and values to record. Browser click and HTTP metadata can still appear without a trace.

Replay uses captured values and structured screen checkpoints. The real app runs only during capture. Recorded runs and maps are stored locally per checkout and revision so the comparison can be reopened.

### Validation

- The automated suite covers trace limits, concurrent run IDs, step alignment, final-state diffs, and comparison restoration.
- The native Electron smoke test starts the synthetic sandbox, records the two cases from one click, opens the stock-check citation, replays a checkpoint, and checks that replay submits no further reservations. It then restarts the desktop and verifies that the comparison and its source selection return.

## Explorer controls restored

Runfacet's first standalone trace viewer grouped step evidence and transport under a single run view. The dock now exposes Code, Payload, and Changes directly, and Code lists the selected node's mapped relationships. The system canvas carries the legend, recorded events, and timeline controls. A live trace can grow its graph while recording, and the current step has a visible marker.

Live following is separate from recording. Pausing it keeps the current selection steady while new observations continue to arrive. Playback advances stored trace steps or observed browser events, and returning to Live resumes following new interactions. Detached panes leave the layout so the remaining docks can use the full workspace.

Validation covered a browser click producing live map nodes, the active marker moving, relationship and payload inspection, recorded field diffs, browser-event and step playback, context-aware suggestions, and pane expansion and redocking.

## Automatic project maps and TypeScript

Opening a workspace starts a worker that enumerates the working tree with Git and reads eligible files in batches. This catches disconnected entry points, untracked files and local renames. Babel parses JavaScript and TypeScript without executing project code. Direct compiler path settings are read as JSON with comments. The worker reports progress and publishes one graph when the scan completes.

The project graph keeps file connections separate from folder summaries. A summary holds indices of the original edges. The inspector uses these indices for evidence and path finding uses only file edges. Each workspace retains one overview in memory. Each window receives the overview once per scan and reuses it across subsequent updates. Saved focused maps and traces remain independent of that index.

### Stack

The desktop, both sandbox preloads, analysis worker, backend instrumentation and renderer now use strict TypeScript. Shared IPC types cover request arguments, return values and notifications. Runtime checks still validate file paths, external traces and IPC senders. See the [development guide](../README.md#development) for the source layout, build and verification commands.

## Function maps

The background worker publishes the import graph first. It then loads Runfacet's TypeScript compiler and constructs an in-memory program using the same source snapshot and local module resolver. The compiler host reads only the supplied project sources and skips standard libraries, ambient package discovery and code generation. TypeScript is now a runtime dependency.

Each function is a child of its file. Links follow TypeScript's resolved declarations, and every caller and callee pair retains the lines of its call sites. Module-level invocations get their own node. Import edges and call edges have separate endpoints, so tracing a function cannot take a shortcut through a file or folder. File totals and summary indices remain stable through both scan phases.

The second snapshot preserves the selected file or import path. If analysis fails, the import graph remains usable and the workspace can retry. Function metadata is ephemeral and rebuilt on refresh. The renderer indexes parent and adjacency lists per snapshot and pages the visible nodes in large files. Role and line information distinguish functions with the same name.

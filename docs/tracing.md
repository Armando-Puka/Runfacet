# Connect a sandbox to Runfacet

In App Preview, connect a local development URL and enable **Record events**. On the preview's main page, Runfacet exposes an optional window.runfacetTrace bridge. Your app chooses the values to send. The bridge does not inspect function arguments, form inputs, or response bodies automatically.

## Emit a browser-correlated run

Call begin from the action handler. Give a run a short name, a stable operation ID, and a seed label that describes its starting fixture. Send each checkpoint and finish the run with its actual outcome.

~~~js
const recorder = window.runfacetTrace
const run = recorder?.begin({
  title: 'Reserve two units',
  operation: 'reserve-inventory',
  seed: 'available=6',
})

const output = validateReservation(input, before)
recorder?.step(run, {
  key: 'stock-check',
  label: 'Check available stock',
  branch: output.accepted ? 'reserved' : 'insufficient-stock',
  source: { path: 'src/reservations.js', start: 12, end: 18 },
  input,
  output,
})
recorder?.finish(run, output.accepted ? 'Reserved' : 'Rejected')
~~~

For server work, pass the run ID as part of your request. Return the step data your development instrumentation recorded, then forward it through the bridge. This keeps unrelated concurrent operations separate. Only the attached same-origin preview can submit packets to Runfacet while recording is enabled. Outside the preview, the optional bridge calls do nothing.

Steps can include input, output, before, and after JSON values. Include an optional checkpoint containing a title, a message, and fields in the form of { label, value } strings captured from your UI. Replay renders that structured checkpoint without invoking browser actions. Keep captured values small and omit credentials and private customer information.

## Compare or import cases

Reuse a step key for the same operation in both runs. When a decision takes different branches, report the branch on the matching decision steps. Runfacet aligns repeated step keys in order, and uses branch changes or unmatched steps to locate the first divergence. A seed match means the producers reported the same starting fixture.

A test runner can write version 1 trace JSON with title, operation, seed, provenance, and a steps array. Use observed for executed cases, inferred for code-based analysis, and hypothetical for scenarios. Cite files relative to the experiment checkout. In **New experiment**, ask Codex to write separate trace files and use its import_experiment_trace tool. Two imports with the same declared operation and seed open in Compare.

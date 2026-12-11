# Runfacet dev journal

## Live run tracing

T3 Code uses Lucide for its UI icons. Runfacet uses the vanilla Lucide package so the desktop UI can share that vocabulary without adding a frontend framework.

The first end-to-end case uses the inventory sandbox. Run a reservation of 2 and one of 9 against independent copies of the six-unit seed. The accepted run changes its copy from 6 to 4. The rejected run stays at 6. The comparison should identify the stock check as the branch that diverges.

The preview provides a small opt-in trace bridge to the attached local app. It correlates explicit trace packets with the browser action. The app supplies the operation, step keys, branch, and values to record. Browser click and HTTP metadata can still appear without a trace.

Replay uses captured values and structured screen checkpoints. The real app runs only during capture. Recorded runs and maps are stored locally per checkout and revision so the comparison can be reopened.

### Validation

- The automated suite covers trace limits, concurrent run IDs, step alignment, final-state diffs, and comparison restoration.
- The native Electron smoke test starts the synthetic sandbox, records the two cases from one click, opens the stock-check citation, replays a checkpoint, and checks that replay submits no further reservations. It then restarts the desktop and verifies that the comparison and its source selection return.

<img src="assets/runfacet.svg" width="80" height="80" alt="">

# Runfacet

Runfacet is a desktop workspace for exploring how software runs. Open a Git checkout to see a project map, follow a recorded run, or ask Codex about an operation. Select a connection to inspect the relevant lines and execution evidence.

## Run locally

Install Git and Node.js 24 or later for the full development and tracing workflow. The desktop build requires at least Node.js 22.12.

```sh
npm ci
npm start
```

Pick a Git working tree or open one directly with `npm start -- /path/to/checkout`. Project indexing, local import maps, preview and trace replay work without an account. Chat and AI-generated maps use the optional [Codex CLI](https://developers.openai.com/codex/cli/). Run `codex login` and sign in with ChatGPT to enable them.

## Try a local example

1. Open this checkout and choose **System map**. Double-click a JavaScript or TypeScript file to inspect its functions and calls.
2. In **App preview**, choose **Run backend** and select [examples/order-desk/server.mjs](examples/order-desk/server.mjs).
3. Click **Place order** and open the request in **Evidence**. The demo uses in-memory SQLite. You can inspect the browser activity, server calls and database operations without setting up a database.

Only launch code you trust. A backend runs with your permissions and environment. Chat sends prompts and relevant checkout context through your Codex account. Runfacet stores history, chats and completed runs locally without encryption. Use synthetic data for demos, traces and public reports.

Read the [user guide](docs/guide.md) for remote sources, shortcuts, experiments and playback. See [trace instrumentation](docs/tracing.md) to connect an app or test.

## Development

Runfacet uses Electron, strict TypeScript and native DOM, CSS and SVG. Babel parses imports. The TypeScript compiler resolves calls at runtime, including in JavaScript projects. Chromium coverage and Node hooks provide execution evidence. The renderer uses Lucide and Markdown-it with Node integration disabled.

Electron's main process owns the workspace and [local storage](docs/guide.md#local-data). The renderer calls it through a typed preload bridge. **Run backend** starts the selected project's Node server in a child process. Runfacet itself needs no API server or database service.

| Directory | Responsibility |
| --- | --- |
| [src/main](src/main/) | Electron windows, workspace history, Git, chats, previews and run recording |
| [src/preload](src/preload/) | Separate sandbox bridges for the desktop and the inspected app |
| [src/analysis](src/analysis/) | Background worker, module resolution and function graphs |
| [src/backend](src/backend/) | Node process launch, probes, request protocol and database observation |
| [src/renderer](src/renderer/) | Window shell, map, chat, evidence, preview and styles |
| [src/shared](src/shared/) | IPC contracts, workspace and map types, trace comparison and layout |
| [scripts](scripts/) and [assets](assets/) | Build, launcher, smoke test, packaging and the [canonical mark](assets/runfacet.svg) |

| Command | Result |
| --- | --- |
| `npm run typecheck` | Check the application and tooling without writing files |
| `npm run build` | Recreate `dist/`, copy renderer assets and generate native icons |
| `npm test` | Build and run the Node test suite |
| `npm run smoke` | Open an isolated demo in Electron with Codex disabled. Requires a graphical session |
| `npm start` | Rebuild and launch the desktop app |
| `npm run sandbox:example` | Serve the [inventory sandbox](examples/browser-sandbox/) on loopback |
| `npm run package` | Build an unpacked application for the current platform in `out/` |

Use `.js` extensions in relative TypeScript imports. NodeNext emits ES modules and compiles the sandbox preloads and development launcher from `.cts` to CommonJS. The [tests](test/) use Node's native `.mjs` runner against emitted modules. The examples intentionally use JavaScript so they can run directly and exercise JavaScript analysis.

Packaging stages a clean build and reinstalls only locked runtime dependencies from the npm cache populated by `npm ci`. Electron may need to download its platform binary on first use. The Node preload and worker run from ordinary files. The build generates PNG and ICO assets from the SVG and uses `iconutil` for ICNS on macOS. The package is for local testing. Release signing, notarization and publishing are separate.

Keep credentials, local profiles, checkout paths and captures out of version control. Review changes and new files before sharing. The npm `private` flag prevents accidental registry publication.

### Optional Linux check with Docker

From the repository root, use a **local** Docker Engine and BuildKit builder. This command needs no host Node installation.

```sh
BUILDX_GIT_INFO=0 docker build --progress=plain --output=type=cacheonly .
```

The [Dockerfile](Dockerfile) uses Node 24 and `npm ci` with the lockfile. After dependency installation it disables external networking, runs `npm run typecheck` and runs `npm test`, including the build and loopback demos. Tests create their own Git repositories. The [context allowlist](.dockerignore) excludes checkout history, local settings and generated files. Update it when adding a source directory or fixture.

BuildKit keeps results in its local cache. Add `--no-cache` to rerun unchanged checks. Run Electron smoke tests, packaging and platform-specific icon checks on the host.

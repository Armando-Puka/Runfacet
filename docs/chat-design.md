# Chat in Runfacet

The reading column stays focused on a single investigation. The workspace, maps and evidence stay available while the user switches chats. A chat owns its draft, transcript, model, effort and pending follow-ups. A fork copies the conversation through the chosen point. It does not duplicate the checkout or roll back files.

## Interaction references

- [T3 Code’s composer](https://t3.codes/docs/composer) and [keyboard bindings](https://t3.codes/docs/keybindings) informed the placement of model and effort controls, prompt recall and queue editing. Runfacet queues a follow-up for the next turn. It never silently converts a follow-up into an interruption.
- [T3 Code’s thread sidebar](https://t3.codes/docs/thread-sidebar) and [Claude’s sidebar](https://support.claude.com/en/articles/18694317-get-started-with-the-new-look-in-claude) informed the split between pinned conversations, recent work and archived chats. A single search opens any matching conversation in the current checkout.
- [Claude’s model controls](https://support.claude.com/en/articles/8664678-change-the-model-effort-and-thinking-settings) informed the two adjacent selectors. The [Codex app server](https://developers.openai.com/codex/app-server/) supplies the actual models and supported reasoning levels. Runfacet checks both before sending a turn.
- [OpenAI’s Codex workflow guide](https://developers.openai.com/blog/mastering-codex-remote-for-engineering) informed branching, queued follow-ups and context visibility. Runfacet uses a bounded transcript when continuing a fork or a chat after restart, so a fresh session can use Runfacet’s map and evidence tools.
- [Apple’s materials guidance](https://developer.apple.com/design/human-interface-guidelines/materials) informed the separation of frosted controls from opaque code and prose. The macOS window uses Electron vibrancy. Translucent surfaces, subtle inset highlights and a reduced-transparency fallback carry the treatment across themes.

## Runfacet-specific choices

A reference is a link to a source path in the checkout. The native picker and file drops use the same repository checks as Evidence. A browser event is included in a prompt only when explicitly requested. Explore keeps the existing read-only policy. New experiment opens an isolated checkout and passes the chosen model and effort to the first turn.

The chat uses a compact activity disclosure, right-aligned blue prompts and unboxed answers. Each answer links directly to its published map.

## Activity and interaction feedback

The activity summary stays in the same place while a turn streams. Only the active label gets a short sweep of light every three seconds. The operating system’s reduced-motion preference disables the sweep and transitions. File reads, searches and directory listings come from [Codex command actions](https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/schema/typescript/v2/CommandAction.ts). Unclassified commands get a terminal icon. The disclosure contains visible progress messages and command results in the order received.

Hover or focus a message action to see its label. Move the pointer onto a hint to keep it open, or press Escape to dismiss it. These interactions follow the [W3C tooltip pattern](https://www.w3.org/WAI/ARIA/apg/patterns/tooltip/). A successful copy briefly shows a check mark. A rejected copy shows a failure message.

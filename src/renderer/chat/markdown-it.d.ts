// Chromium loads the standalone browser bundle through a file URL.
declare module '*/markdown-it/dist/browser/markdown-it.esm.min.mjs' {
  import MarkdownIt from 'markdown-it'
  export default MarkdownIt
}

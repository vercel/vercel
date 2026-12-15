// `@vercel/board/cli` and `@vercel/board/cli/commands` are subpath exports,
// which `moduleResolution: node` doesn't read: typed as board types them.
declare module '@vercel/board/cli' {
  export * from '@vercel/board/dist/cli-embedded.mjs';
}

declare module '@vercel/board/cli/commands' {
  export * from '@vercel/board/dist/cli-commands.mjs';
}

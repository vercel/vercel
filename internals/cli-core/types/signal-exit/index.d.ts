declare module 'signal-exit' {
  export default function onExit(
    callback: (code: number | null, signal: string | null) => void,
    options?: { alwaysLast?: boolean }
  ): () => void;
}

// Stand-in for the Mermaid converter that Excalidraw can load lazily (diagram dialog and
// pasted diagram text). Left out of this build: it weighs several MiB and pulls a large
// dependency tree. Callers already handle a failure (the text is pasted as plain text).

export async function parseMermaidToExcalidraw(): Promise<never> {
  throw new Error('Mermaid import is not available in this build');
}

export const DEFAULT_FONT_SIZE = 20;

/** Minimal chat Markdown: headings/lists stay plain, and only React text is rendered. */
export type ChatInline = { kind: "text" | "code" | "bold" | "italic" | "strike"; text: string };

const TOKEN = /(\[[^\]\r\n]{1,160}\]\((?:https?:\/\/|www\.)[^\s<>\r\n)]*(?:\([^\s<>\r\n)]*\)[^\s<>\r\n)]*)*\)|(?:https?:\/\/|www\.)[^\s<>"\x27]+)|\\([*`_~\\])|`([^`\r\n]+)`|\*\*(?=\S)([^*\r\n]*?\S)\*\*|(?<![\p{L}\p{N}_])__(?=\S)([^_\r\n]*?\S)__(?![\p{L}\p{N}_])|(?<!\*)\*(?![\s*])([^*\r\n]*?[^\s*])\*(?!\*)|(?<![\p{L}\p{N}_])_(?![\s_])([^_\r\n]*?[^\s_])_(?![\p{L}\p{N}_])|~~(?=\S)([^~\r\n]*?\S)~~/giu;

export function splitChatInline(body: string): ChatInline[] {
  const parts: ChatInline[] = [];
  let last = 0;
  const pushText = (text: string) => {
    if (!text) return;
    const previous = parts.at(-1);
    if (previous?.kind === "text") previous.text += text;
    else parts.push({ kind: "text", text });
  };
  for (const hit of body.matchAll(TOKEN)) {
    const start = hit.index;
    pushText(body.slice(last, start));
    if (hit[1] || hit[2]) pushText(hit[1] ?? hit[2]);
    else if (hit[3]) parts.push({ kind: "code", text: hit[3] });
    else if (hit[4] || hit[5]) parts.push({ kind: "bold", text: hit[4] ?? hit[5] });
    else if (hit[6] || hit[7]) parts.push({ kind: "italic", text: hit[6] ?? hit[7] });
    else if (hit[8]) parts.push({ kind: "strike", text: hit[8] });
    last = start + hit[0].length;
  }
  pushText(body.slice(last));
  return parts;
}

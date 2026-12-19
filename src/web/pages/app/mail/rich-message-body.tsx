import { useState } from "react";
import DOMPurify from "dompurify";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { cn } from "@/web/lib/cn";

const allowedUrl = (value: string): string | null => {
  try {
    const url = new URL(value.trim());
    return ["https:", "http:", "mailto:"].includes(url.protocol) ? url.href : null;
  } catch { return null; }
};

const purify = {
  ALLOWED_TAGS: ["p", "br", "strong", "b", "em", "i", "u", "s", "strike", "del", "a"],
  ALLOWED_ATTR: ["href"],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
};

export function richFromText(text: string) {
  const chars: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
  return `<p>${text.replace(/[&<>]/g, (c) => chars[c]).replace(/\r?\n/g, "<br>")}</p>`;
}

/** Text-only clients can still see a link's destination. */
function plainFallback(html: string) {
  const body = new DOMParser().parseFromString(html, "text/html").body;
  const read = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const text = Array.from(node.childNodes).map(read).join("");
    if (node.nodeName === "BR") return "\n";
    if (node.nodeName === "A") {
      const href = (node as Element).getAttribute("href") ?? "";
      return href && text !== href ? `${text} (${href})` : text;
    }
    return text;
  };
  return Array.from(body.childNodes).map(read).join("\n");
}

export default function RichMessageBody({ html, label, spellCheck, lang, onChange }: {
  html: string;
  label: string;
  spellCheck: boolean;
  lang: string;
  onChange: (body: { text: string; html: string }) => void;
}) {
  const editor = useEditor({
    extensions: [StarterKit.configure({
      blockquote: false, bulletList: false, code: false, codeBlock: false, heading: false,
      horizontalRule: false, listItem: false, listKeymap: false, orderedList: false,
      link: { openOnClick: false, autolink: false, linkOnPaste: false, isAllowedUri: (url) => !!allowedUrl(url) },
    })],
    content: DOMPurify.sanitize(html, purify),
    editorProps: {
      attributes: {
        role: "textbox", "aria-label": label, "aria-multiline": "true", spellcheck: String(spellCheck), lang,
        class: "min-h-28 grow px-4 py-3 whitespace-pre-wrap [overflow-wrap:anywhere] text-[14.5px] leading-relaxed outline-none [&_a]:text-brand-hover [&_a]:underline [&_strong]:font-bold",
      },
      transformPastedHTML: (value) => DOMPurify.sanitize(value, purify),
    },
    onUpdate: ({ editor }) => {
      const html = DOMPurify.sanitize(editor.getHTML(), purify);
      onChange({ text: plainFallback(html), html });
    },
  });
  const formats = useEditorState({ editor, selector: ({ editor }) => ({
    bold: !!editor?.isActive("bold"), italic: !!editor?.isActive("italic"),
    underline: !!editor?.isActive("underline"), link: !!editor?.isActive("link"),
  }) });
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const applyLink = () => {
    const href = link === null ? null : allowedUrl(link);
    if (!editor || !href) { setError(true); return; }
    const chain = editor.chain().focus().extendMarkRange("link");
    if (editor.state.selection.empty && !editor.isActive("link")) {
      chain.insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] }).run();
    } else {
      chain.setLink({ href }).run();
    }
    setLink(null);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="group" aria-label="Message formatting" className="flex shrink-0 flex-wrap items-center gap-1 border-b border-line px-3 py-1">
        {([
          ["bold", "Bold", "B", "font-bold", () => editor?.chain().focus().toggleBold().run()],
          ["italic", "Italic", "I", "italic", () => editor?.chain().focus().toggleItalic().run()],
          ["underline", "Underline", "U", "underline", () => editor?.chain().focus().toggleUnderline().run()],
          ["link", "Link", "Link", "", () => { setLink(String(editor?.getAttributes("link").href ?? "")); setError(false); }],
        ] as const).map(([key, name, text, style, toggle]) => (
          <button key={key} type="button" disabled={!editor} title={name} aria-label={name} aria-pressed={formats?.[key] ?? false}
            className={cn("min-h-8 min-w-8 rounded-md px-2 text-sm text-muted hover:bg-hover hover:text-fg max-sm:min-h-11",
              formats?.[key] && "bg-brand-soft text-fg", style)}
            onMouseDown={(e) => e.preventDefault()} onClick={toggle}>{text}</button>
        ))}
      </div>
      {link !== null && (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-line px-3 py-1">
          <input autoFocus aria-label="Link URL" placeholder="https://…" value={link} onChange={(e) => { setLink(e.target.value); setError(false); }} aria-invalid={error} className="min-w-0 flex-1 rounded border border-line px-2 py-1 text-sm"
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); applyLink(); }
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setLink(null); editor?.commands.focus(); }
            }} />
          <button type="button" onClick={applyLink} className="rounded px-2 py-1 text-sm font-medium hover:bg-hover">Apply link</button>
          {formats?.link && <button type="button" onClick={() => { editor?.chain().focus().extendMarkRange("link").unsetLink().run(); setLink(null); }} className="rounded px-2 py-1 text-sm hover:bg-hover">Remove link</button>}
          <button type="button" aria-label="Cancel link" onClick={() => { setLink(null); editor?.commands.focus(); }} className="rounded px-2 py-1 text-sm hover:bg-hover">Cancel</button>
          {error && <p role="alert" className="w-full text-xs text-bad">Use an https://, http:// or mailto: link.</p>}
        </div>
      )}
      <EditorContent editor={editor} className="min-h-0 flex-1 overflow-y-auto" />
    </div>
  );
}

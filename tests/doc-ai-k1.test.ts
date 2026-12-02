import { describe, it, expect } from "vitest";
import { markdownToDocNodes } from "@/web/pages/app/work/doc-ai-k1";

describe("Wave K1 markdownToDocNodes", () => {
  it("converts headings, bullet lists, ordered lists, and paragraphs into Tiptap JSON nodes", () => {
    const input = [
      "## Launch Plan",
      "First paragraph of context.",
      "- Prepare release notes",
      "- Notify beta testers",
      "1. Verify health check",
      "2. Tag release",
    ].join("\n");

    const nodes = markdownToDocNodes(input);
    expect(nodes).toEqual([
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Launch Plan" }] },
      { type: "paragraph", content: [{ type: "text", text: "First paragraph of context." }] },
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Prepare release notes" }] }] },
          { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Notify beta testers" }] }] },
        ],
      },
      {
        type: "orderedList",
        content: [
          { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Verify health check" }] }] },
          { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Tag release" }] }] },
        ],
      },
    ]);
  });

  it("returns empty array for whitespace-only input", () => {
    expect(markdownToDocNodes("  \n \n  ")).toEqual([]);
  });
});

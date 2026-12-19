import { describe, expect, it } from "vitest";
import { splitChatInline } from "@/web/lib/chat-inline";

describe("chat inline formatting", () => {
  it("structures formatting without interpreting markup or code as HTML", () => {
    expect(splitChatInline("**b** *i* _also italic_ ~~s~~ `**literal**` <b>literal</b>")).toEqual([
      { kind: "bold", text: "b" }, { kind: "text", text: " " },
      { kind: "italic", text: "i" }, { kind: "text", text: " " },
      { kind: "italic", text: "also italic" }, { kind: "text", text: " " },
      { kind: "strike", text: "s" }, { kind: "text", text: " " },
      { kind: "code", text: "**literal**" }, { kind: "text", text: " <b>literal</b>" },
    ]);
  });
  it("leaves Markdown links and raw URLs intact for the safe link renderer", () => {
    const text = "https://example.com/_docs_ and [*An example*](https://example.com/file)";
    expect(splitChatInline(text)).toEqual([{ kind: "text", text }]);
  });
  it("keeps escapes, ordinary identifiers, line breaks, and missing delimiters readable", () => {
    expect(splitChatInline("\\*word\\* snake_case_name\n**unclosed")).toEqual([
      { kind: "text", text: "*word* snake_case_name\n**unclosed" },
    ]);
  });
});

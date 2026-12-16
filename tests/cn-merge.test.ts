import { describe, expect, it } from "vitest";
import { cn } from "../src/web/lib/cn";

describe("cn (clsx + tailwind-merge)", () => {
  it("resolves conflicting Tailwind max-width utilities so wide Dialogs are never crushed by max-w-lg", () => {
    expect(cn("max-w-lg", "max-w-4xl")).toBe("max-w-4xl");
    expect(cn("w-[calc(100%-2rem)] max-w-lg", "max-w-5xl")).toBe("w-[calc(100%-2rem)] max-w-5xl");
  });

  it("preserves Multies custom semantic color tokens alongside font sizes", () => {
    expect(cn("text-sm text-muted", "text-fg")).toBe("text-sm text-fg");
    expect(cn("text-[13px] text-fg", "text-muted")).toBe("text-[13px] text-muted");
    expect(cn("text-xs text-brand-hover", "font-semibold")).toBe("text-xs text-brand-hover font-semibold");
  });

  it("merges surface backgrounds, borders, and padding cleanly", () => {
    expect(cn("bg-surface border-line", "bg-elevated")).toBe("border-line bg-elevated");
    expect(cn("px-3 py-2", "px-6")).toBe("py-2 px-6");
  });
});

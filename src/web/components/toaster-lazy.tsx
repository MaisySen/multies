import { useEffect, useState } from "react";
import { Toaster } from "sonner";
import { useAppearance } from "./theme";

/** Sonner, themed with the app tokens and following appearance. Loaded lazily outside the entry bundle. */
export function ThemedToaster() {
  const { resolved } = useAppearance();
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const m = window.matchMedia("(max-width: 639px)");
    const on = () => setPhone(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return (
    <Toaster
      theme={resolved}
      position={phone ? "top-center" : "bottom-right"}
      gap={8}
      toastOptions={{
        classNames: {
          toast: "!rounded-xl !border !border-line !bg-elevated !text-fg !shadow-pop !font-sans !text-[13px] motion-reduce:!transition-none",
          description: "!text-muted",
          actionButton: "!bg-brand !text-brand-fg !rounded-md",
          cancelButton: "!bg-fill !text-fg !rounded-md",
          error: "[&_[data-icon]]:!text-bad",
          success: "[&_[data-icon]]:!text-ok",
          warning: "[&_[data-icon]]:!text-warn",
        },
      }}
    />
  );
}

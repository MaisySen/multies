import { useCallback, useEffect, useRef, useState, type Ref } from "react";
import { useMutation } from "@tanstack/react-query";
import { Dialog } from "@/web/components/ui/dialog";
import { Button } from "@/web/components/ui/button";
import { QrCode } from "@/web/components/qr";
import { IconRefresh, IconSmartphone } from "@/web/components/ui/icon";
import { ApiError, isTransientError } from "@/web/lib/api";
import { mnetAddHref, mnetApi, MNET_PLAY_URL } from "@/web/lib/mnet";
import { cn } from "@/web/lib/cn";
import { clockWords, codeClock } from "./devices-model";

/** A code on screen: its public page (the QR), the code itself and when it runs out (milliseconds). */
export interface LiveCode { url: string; code: string; expiresAt: number }

export const CANT_REACH = "Can't reach Multies right now.";

/** The sentence for a failed request: the plan's words when Multies did not answer, else the server's own sentence. */
/** True when asking again can help: not when adding devices is off here (404) or not allowed for this person (403). */
export function canRetry(err: unknown): boolean {
  return !(err instanceof ApiError && (err.status === 403 || err.status === 404));
}

export function problemText(err: unknown): string {
  if (isTransientError(err) || !(err instanceof ApiError) || err.status >= 500 || !err.message) return CANT_REACH;
  return err.message;
}

/**
 * Mnet for Multies, way B: Add a device. Each opening makes a new one use code that lasts five minutes; closing drops
 * it. The QR goes once the code runs out, with Get a new code in its place. The QR is drawn here (uqr), never fetched.
 */
export function AddDeviceDialog({ open, onClose, workspaceId }: { open: boolean; onClose: () => void; workspaceId: string }) {
  const [now, setNow] = useState(() => Date.now());
  const [code, setCode] = useState<LiveCode | null>(null);
  const [refreshed, setRefreshed] = useState(false);
  const generation = useRef(0);
  const newCodeRef = useRef<HTMLButtonElement>(null);
  const codeRef = useRef<HTMLDivElement>(null);
  const { mutate, reset, isPending, isError, error } = useMutation({ mutationFn: () => mnetApi.createAddCode(workspaceId) });
  const request = useCallback((byPerson: boolean) => {
    const g = ++generation.current;
    setCode(null);
    setRefreshed(byPerson);
    mutate(undefined, {
      onSuccess: (r) => {
        if (g !== generation.current) return; // an answer for a dialog that was closed or asked again since
        const t = Date.now();
        setNow(t);
        setCode({ url: r.url, code: r.code, expiresAt: t + Math.max(0, r.expiresIn) * 1000 });
      },
    });
  }, [mutate]);
  useEffect(() => {
    if (open) request(false);
    else { generation.current++; setCode(null); reset(); }
  }, [open, request, reset]);
  useEffect(() => {
    if (!code) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [code]);
  const expired = !!code && codeClock(code.expiresAt, now).expired;
  // Focus follows the one thing to do: Get a new code once the code runs out, then the new code once it is here.
  useEffect(() => {
    if (!expired) return;
    const id = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body || newCodeRef.current?.closest("dialog")?.contains(active)) newCodeRef.current?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [expired]);
  useEffect(() => {
    if (!code || !refreshed) return;
    const id = requestAnimationFrame(() => codeRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [code, refreshed]);
  return (
    <Dialog open={open} onClose={onClose} title="Add a device" className="sm:max-w-md">
      <AddDeviceBody
        status={code ? "ready" : isPending ? "loading" : isError ? "error" : "loading"}
        error={error}
        code={code}
        now={now}
        busy={isPending}
        onNewCode={() => request(true)}
        newCodeRef={newCodeRef}
        codeRef={codeRef}
      />
    </Dialog>
  );
}

/** What the dialog shows, from plain props (rendered in tests at any second of the countdown). */
export function AddDeviceBody({ status, error, code, now, busy, onNewCode, newCodeRef, codeRef }: {
  status: "loading" | "ready" | "error"; error?: unknown; code: LiveCode | null; now: number; busy?: boolean; onNewCode: () => void;
  newCodeRef?: Ref<HTMLButtonElement>; codeRef?: Ref<HTMLDivElement>;
}) {
  const clock = code ? codeClock(code.expiresAt, now) : null;
  return (
    <div className="text-center">
      <p className="text-[15px] leading-relaxed text-fg">Scan this code with the phone you want to add, then tap Open in Mnet.</p>
      <div className="mx-auto mt-5 grid h-[220px] w-[220px] place-items-center">
        {status === "ready" && code && clock && !clock.expired ? (
          <div ref={codeRef} tabIndex={-1} className="rounded-xl outline-none focus-visible:ring-4 focus-visible:ring-brand/30" data-testid="mnet-add-qr">
            <QrCode value={code.url} size={220} label={`QR code to add a phone to Mnet. It expires in ${clockWords(clock.left)}.`} />
          </div>
        ) : status === "ready" && clock?.expired ? (
          <div className="grid h-full w-full place-items-center rounded-xl border border-dashed border-line-strong bg-fill/50 p-4" data-testid="mnet-add-expired">
            <p className="text-sm font-medium text-fg">This code has expired.</p>
          </div>
        ) : status === "error" ? (
          <div role="alert" className="grid h-full w-full place-items-center rounded-xl border border-line bg-fill/50 p-4">
            <p className="text-sm font-medium text-fg">{problemText(error)}</p>
          </div>
        ) : (
          <div className="h-full w-full animate-pulse rounded-xl bg-fill" role="status" aria-label="Making a code" />
        )}
      </div>
      <div className="mt-4 min-h-11">
        {status === "ready" && clock && !clock.expired && (
          <p className="text-sm text-muted" data-testid="mnet-add-clock">
            <span aria-hidden>Code expires in <span className="font-medium tabular-nums text-fg">{clock.label}</span></span>
            <span className="sr-only">Code expires in {clockWords(clock.left)}</span>
          </p>
        )}
        {(clock?.expired || (status === "error" && canRetry(error))) && (
          <Button ref={newCodeRef} onClick={onNewCode} loading={busy} data-testid="mnet-add-new">
            <IconRefresh className="h-4 w-4" aria-hidden />{status === "error" ? "Try again" : "Get a new code"}
          </Button>
        )}
      </div>
      <p className="sr-only" role="status">{clock?.expired ? "This code has expired." : ""}</p>
      {status === "ready" && code && clock && !clock.expired && (
        <a href={mnetAddHref(code.code)} className={cn("mt-1 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-brand-hover underline underline-offset-4 sm:hidden")}>
          <IconSmartphone className="h-4 w-4" aria-hidden />Using this phone? Open in Mnet
        </a>
      )}
      <p className="mt-4 border-t border-line pt-4 text-sm text-muted">
        No Mnet on the phone yet? <a href={MNET_PLAY_URL} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-hover underline underline-offset-4" data-testid="mnet-play">Get it on Google Play</a>
      </p>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { Button } from "./button";

// Search and sort the whole result first. Only build the next set of controls as it
// approaches the viewport. The button also works without IntersectionObserver.
export function useProgressiveList(scope: string, total: number, step = 24) {
  const [page, setPage] = useState({ scope, limit: step });
  const limit = page.scope === scope ? page.limit : step;
  const marker = useRef<HTMLDivElement>(null);
  const more = total > limit;
  useEffect(() => {
    const target = marker.current;
    if (!more || !target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting && !target.contains(document.activeElement)) {
        setPage({ scope, limit: limit + step });
      }
    }, { rootMargin: "400px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [scope, more, limit, step]);
  return {
    limit,
    next: more ? (
      <div ref={marker} className="flex justify-center py-3">
        <Button variant="secondary" onClick={(e) => {
          const list = e.currentTarget.parentElement?.previousElementSibling;
          setPage({ scope, limit: limit + step });
          requestAnimationFrame(() => {
            const row = list?.children[limit];
            const selector = "a[href],button:enabled,[tabindex='0']";
            const target = row?.matches(selector) ? row : row?.querySelector(selector);
            if (target instanceof HTMLElement) target.focus();
          });
        }}>Show more ({limit} of {total})</Button>
      </div>
    ) : null,
  };
}

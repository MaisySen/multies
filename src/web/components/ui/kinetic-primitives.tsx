/**
 * Zero-dependency, strict-CSP-safe Kinetic Design Primitives adapted to Multies DES1 tokens:
 * - AnimatedStepper & Step: fluid directional transitions with dynamic ResizeObserver height
 * - GlowingEdgeCard: pointer-reactive mesh gradient edge & spotlight glow (Light/Dark safe)
 * - RadiantPromptInput: rotating conic-gradient border AI prompt composer
 * - AuroraAiAvatar: minimalist diffused cyan/violet/blue aurora sphere with geometric white face
 * - CursorGlowButton & CursorGlowLink: interactive CTA with cursor-tracking radial glow + arrow
 */
import React, {
  Children,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { Link, type LinkProps } from "react-router";
import { cn } from "@/web/lib/cn";
import { IconArrowRight, IconArrowUp, IconCheck } from "@/web/components/ui/icon";

/* -------------------------------------------------------------------------- */
/* 1. AnimatedStepper & Step                                                  */
/* -------------------------------------------------------------------------- */

export interface AnimatedStepperProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  initialStep?: number;
  onStepChange?: (step: number) => void;
  onFinalStepCompleted?: () => void;
  backButtonText?: string;
  nextButtonText?: string;
  completeButtonText?: string;
  disableStepIndicators?: boolean;
  hideFooter?: boolean;
  cardClassName?: string;
}

export function AnimatedStepper({
  children,
  initialStep = 1,
  onStepChange,
  onFinalStepCompleted,
  backButtonText = "Back",
  nextButtonText = "Continue",
  completeButtonText = "Done",
  disableStepIndicators = false,
  hideFooter = false,
  cardClassName,
  className,
  ...rest
}: AnimatedStepperProps) {
  const stepsArray = Children.toArray(children);
  const totalSteps = stepsArray.length;
  const [currentStep, setCurrentStep] = useState<number>(
    Math.min(Math.max(1, initialStep), Math.max(1, totalSteps)),
  );
  const [direction, setDirection] = useState<1 | -1>(1);
  const [completed, setCompleted] = useState(false);

  const isLastStep = currentStep === totalSteps;

  const goToStep = (nextStep: number) => {
    if (nextStep < 1 || nextStep > totalSteps) return;
    setDirection(nextStep >= currentStep ? 1 : -1);
    setCompleted(false);
    setCurrentStep(nextStep);
    onStepChange?.(nextStep);
  };

  const handleBack = () => {
    if (currentStep > 1) goToStep(currentStep - 1);
  };

  const handleNext = () => {
    if (isLastStep) {
      if (onFinalStepCompleted) {
        setCompleted(true);
        onFinalStepCompleted();
      } else {
        goToStep(1);
      }
    } else {
      goToStep(currentStep + 1);
    }
  };

  return (
    <div className={cn("w-full", className)} {...rest}>
      <div
        className={cn(
          "mx-auto w-full overflow-hidden rounded-3xl border border-line bg-surface shadow-sm",
          cardClassName,
        )}
      >
        {/* Step Indicators */}
        <div
          className="flex w-full items-center px-6 pb-3 pt-6 sm:px-8 sm:pt-7"
          role="list"
          aria-label="Steps"
        >
          {stepsArray.map((_, index) => {
            const stepNumber = index + 1;
            const status =
              completed || currentStep > stepNumber
                ? "complete"
                : currentStep === stepNumber
                  ? "active"
                  : "inactive";
            const isNotLast = index < totalSteps - 1;

            return (
              <React.Fragment key={stepNumber}>
                <button
                  type="button"
                  role="listitem"
                  disabled={disableStepIndicators}
                  onClick={() => !disableStepIndicators && goToStep(stepNumber)}
                  aria-current={status === "active" ? "step" : undefined}
                  aria-label={`Step ${stepNumber}`}
                  className={cn(
                    "relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 text-xs font-semibold tabular-nums transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                    !disableStepIndicators && "cursor-pointer",
                    status === "complete" && "border-brand bg-brand text-brand-fg",
                    status === "active" &&
                      "border-brand bg-surface text-brand-hover ring-4 ring-brand/15",
                    status === "inactive" &&
                      "border-line-strong bg-fill/70 text-muted hover:border-line-strong hover:text-fg",
                  )}
                >
                  {status === "complete" ? (
                    <IconCheck className="h-4 w-4" aria-hidden />
                  ) : (
                    <span>{stepNumber}</span>
                  )}
                </button>
                {isNotLast && (
                  <div className="relative mx-2.5 h-0.5 flex-1 overflow-hidden rounded-full bg-line sm:mx-4">
                    <div
                      className="h-full origin-left rounded-full bg-brand transition-transform duration-500 ease-out"
                      style={{
                        transform: `scaleX(${completed || currentStep > stepNumber ? 1 : 0})`,
                      }}
                    />
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </div>

        {/* Dynamic-Height Animated Content */}
        <DynamicStepBody stepKey={currentStep} direction={direction}>
          {stepsArray[currentStep - 1]}
        </DynamicStepBody>

        {/* Footer Controls */}
        {!hideFooter && (
          <div className="flex items-center justify-between gap-3 border-t border-line/70 px-6 py-4 sm:px-8">
            <button
              type="button"
              onClick={handleBack}
              disabled={currentStep === 1}
              className={cn(
                "rounded-lg px-3 py-1.5 text-sm font-medium text-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                currentStep === 1 && "pointer-events-none opacity-0",
              )}
            >
              {backButtonText}
            </button>
            <div className="flex items-center gap-3">
              <span className="text-xs tabular-nums text-subtle">
                {currentStep} of {totalSteps}
              </span>
              <button
                type="button"
                onClick={handleNext}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-brand px-5 text-sm font-semibold text-brand-fg transition-all hover:opacity-92 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2"
              >
                <span>{isLastStep ? (onFinalStepCompleted ? completeButtonText : "Start over") : nextButtonText}</span>
                {!isLastStep && <IconArrowRight className="h-3.5 w-3.5" aria-hidden />}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function DynamicStepBody({
  stepKey,
  direction,
  children,
}: {
  stepKey: number;
  direction: 1 | -1;
  children: ReactNode;
}) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number | undefined>(undefined);

  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    const measure = () => setHeight(el.offsetHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [stepKey, children]);

  return (
    <div
      className="relative overflow-hidden transition-[height] duration-300 ease-out motion-reduce:transition-none"
      style={{ height: height !== undefined ? `${height}px` : "auto" }}
    >
      <div
        ref={innerRef}
        key={stepKey}
        className={cn(
          "px-6 py-4 sm:px-8 sm:py-5",
          direction >= 0 ? "kinetic-step-next" : "kinetic-step-prev",
        )}
      >
        {children}
      </div>
    </div>
  );
}

export function Step({
  title,
  kicker,
  children,
}: {
  title?: string;
  kicker?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2">
      {kicker && <p className="text-xs font-medium text-brand-hover">{kicker}</p>}
      {title && <h3 className="text-lg font-semibold tracking-tight text-fg sm:text-xl">{title}</h3>}
      <div className="text-sm leading-relaxed text-muted">{children}</div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. GlowingEdgeCard                                                         */
/* -------------------------------------------------------------------------- */

export interface GlowingEdgeCardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  introSweep?: boolean;
}

export function GlowingEdgeCard({
  children,
  introSweep = false,
  className,
  onPointerMove,
  ...rest
}: GlowingEdgeCardProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [animating, setAnimating] = useState(false);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    onPointerMove?.(e);
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const px = Math.min(100, Math.max(0, (x / rect.width) * 100));
    const py = Math.min(100, Math.max(0, (y / rect.height) * 100));

    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const dx = x - cx;
    const dy = y - cy;
    const kx = dx !== 0 ? cx / Math.abs(dx) : Infinity;
    const ky = dy !== 0 ? cy / Math.abs(dy) : Infinity;
    const closeness = Math.min(1, Math.max(0, 1 / Math.min(kx, ky)));

    let deg = Math.atan2(dy, dx) * (180 / Math.PI) + 90;
    if (deg < 0) deg += 360;

    el.style.setProperty("--pointer-x", `${px.toFixed(1)}%`);
    el.style.setProperty("--pointer-y", `${py.toFixed(1)}%`);
    el.style.setProperty("--pointer-deg", `${deg.toFixed(1)}deg`);
    el.style.setProperty("--pointer-d", `${(closeness * 100).toFixed(1)}`);

    if (animating) setAnimating(false);
  };

  useEffect(() => {
    if (!introSweep || typeof window === "undefined") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let rafId = 0;
    const startDelay = window.setTimeout(() => {
      const el = cardRef.current;
      if (!el) return;
      setAnimating(true);
      const t0 = performance.now();
      const tick = (now: number) => {
        const dt = now - t0;
        if (dt < 2200 && cardRef.current) {
          const p = dt / 2200;
          const dist = p < 0.5 ? (p * 2) * 85 : (1 - (p - 0.5) * 2) * 85;
          const xPct = 20 + p * 60;
          cardRef.current.style.setProperty("--pointer-x", `${xPct.toFixed(1)}%`);
          cardRef.current.style.setProperty("--pointer-y", "18%");
          cardRef.current.style.setProperty("--pointer-d", `${dist.toFixed(1)}`);
          rafId = requestAnimationFrame(tick);
        } else {
          setAnimating(false);
        }
      };
      rafId = requestAnimationFrame(tick);
    }, 350);

    return () => {
      window.clearTimeout(startDelay);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [introSweep]);

  return (
    <div
      ref={cardRef}
      onPointerMove={handlePointerMove}
      className={cn(
        "glowing-edge-card relative rounded-2xl border border-brand/45 bg-surface shadow-sm transition-shadow duration-300 hover:shadow-md",
        animating && "glowing-edge-animating",
        className,
      )}
      {...rest}
    >
      <div className="glowing-edge-border" aria-hidden="true" />
      <div className="glowing-edge-glow" aria-hidden="true" />
      <div className="relative z-10 flex h-full flex-col rounded-[inherit]">{children}</div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. RadiantPromptInput                                                      */
/* -------------------------------------------------------------------------- */

export interface RadiantPromptInputProps {
  placeholder?: string;
  value?: string;
  onChange?: (value: string) => void;
  onSubmit?: (value: string) => void;
  disabled?: boolean;
  canSubmit?: boolean;
  leftSlot?: ReactNode;
  className?: string;
  ariaLabel?: string;
  inputTestId?: string;
  submitTestId?: string;
}

export function RadiantPromptInput({
  placeholder = "Ask anything...",
  value: controlledValue,
  onChange,
  onSubmit,
  disabled = false,
  canSubmit,
  leftSlot,
  className,
  ariaLabel = "Prompt input",
  inputTestId,
  submitTestId,
}: RadiantPromptInputProps) {
  const [internal, setInternal] = useState("");
  const isControlled = controlledValue !== undefined;
  const value = isControlled ? controlledValue : internal;
  const submitReady = !disabled && (canSubmit !== undefined ? canSubmit : value.trim().length > 0);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!isControlled) setInternal(e.target.value);
    onChange?.(e.target.value);
  };

  const triggerSubmit = () => {
    if (!submitReady) return;
    onSubmit?.(value);
    if (!isControlled) setInternal("");
  };

  return (
    <div className={cn("relative w-full", className)}>
      <div className="radiant-input-wrapper relative rounded-full bg-surface shadow-xs transition-shadow duration-200 focus-within:shadow-md">
        <div className="radiant-input-border rounded-full" aria-hidden="true" />
        <div className="relative z-10 flex h-11 items-center gap-1.5 rounded-full bg-surface pl-2 pr-1.5">
          {leftSlot && <div className="flex shrink-0 items-center">{leftSlot}</div>}
          <input
            type="text"
            value={value}
            onChange={handleChange}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                triggerSubmit();
              }
            }}
            placeholder={placeholder}
            disabled={disabled}
            aria-label={ariaLabel}
            data-testid={inputTestId}
            className={cn(
              "h-full min-w-0 flex-1 border-0 bg-transparent text-[13px] text-fg placeholder:text-subtle focus:outline-none",
              !leftSlot && "pl-2.5",
            )}
          />
          <button
            type="button"
            onClick={triggerSubmit}
            disabled={!submitReady}
            aria-label="Send message"
            data-testid={submitTestId}
            className={cn(
              "flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
              submitReady
                ? "bg-fg text-surface shadow-xs hover:scale-105 active:scale-95"
                : "cursor-not-allowed bg-fill text-subtle opacity-60",
            )}
          >
            <IconArrowUp className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. AuroraAiAvatar (Minimalist Diffused Aurora Sphere + Vector Face)        */
/* -------------------------------------------------------------------------- */

const AURORA_SIZE = {
  sm: "h-6 w-6",
  md: "h-10 w-10",
  lg: "h-16 w-16",
} as const;

export function AuroraAiAvatar({
  size = "md",
  floating = false,
  className,
}: {
  size?: keyof typeof AURORA_SIZE;
  floating?: boolean;
  className?: string;
}) {
  const uid = React.useId().replace(/:/g, "");
  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center select-none",
        AURORA_SIZE[size],
        floating && "kinetic-aurora-float",
        className,
      )}
      aria-hidden="true"
    >
      <svg viewBox="0 0 80 80" className="h-full w-full overflow-visible" fill="none">
        <defs>
          <radialGradient id={`au-base-${uid}`} cx="36%" cy="32%" r="68%">
            <stop offset="0%" stopColor="#67e8f9" stopOpacity="0.95" />
            <stop offset="46%" stopColor="#60a5fa" stopOpacity="0.92" />
            <stop offset="82%" stopColor="#8b5cf6" stopOpacity="0.88" />
            <stop offset="100%" stopColor="#8b5cf6" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={`au-cyan-${uid}`} cx="72%" cy="68%" r="54%">
            <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.82" />
            <stop offset="65%" stopColor="#38bdf8" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
          </radialGradient>
          <filter id={`au-soft-${uid}`} x="-25%" y="-25%" width="150%" height="150%">
            <feGaussianBlur stdDeviation="3.4" />
          </filter>
          <filter id={`au-line-${uid}`} x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="0" stdDeviation="1.2" floodColor="#ffffff" floodOpacity="0.85" />
          </filter>
        </defs>
        {/* Ethereal foggy aurora sphere */}
        <circle cx="40" cy="40" r="34" fill={`url(#au-base-${uid})`} filter={`url(#au-soft-${uid})`} />
        <circle cx="44" cy="44" r="28" fill={`url(#au-cyan-${uid})`} filter={`url(#au-soft-${uid})`} />
        {/* Clean geometric glowing white vector face (high curved eyebrows, dot eyes, L-nose) */}
        <g stroke="#ffffff" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" filter={`url(#au-line-${uid})`}>
          {/* Notion-style high curved eyebrows */}
          <path d="M23 30.5 C25.5 26.5, 31 26.5, 33.5 29.8" />
          <path d="M46.5 29.8 C49 26.5, 54.5 26.5, 57 30.5" />
          {/* Prominent geometric L-shaped nose */}
          <path d="M40.5 31.5 L40.5 46.5 L46 46.5" />
          {/* Calm neutral line */}
          <path d="M34.5 54.5 Q40 56 45.5 54.5" strokeOpacity="0.85" />
        </g>
        {/* Simple dot eyes */}
        <circle cx="29" cy="37.5" r="2.2" fill="#ffffff" />
        <circle cx="51" cy="37.5" r="2.2" fill="#ffffff" />
      </svg>
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. CursorGlowButton & CursorGlowLink                                       */
/* -------------------------------------------------------------------------- */

function updateCursorGlow(e: React.PointerEvent<HTMLElement>) {
  const rect = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty("--glow-x", `${(e.clientX - rect.left).toFixed(1)}px`);
  e.currentTarget.style.setProperty("--glow-y", `${(e.clientY - rect.top).toFixed(1)}px`);
}

export interface CursorGlowButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode;
  showArrow?: boolean;
}

export function CursorGlowButton({
  children,
  showArrow = true,
  className,
  onPointerMove,
  ...rest
}: CursorGlowButtonProps) {
  return (
    <button
      onPointerMove={(e) => {
        updateCursorGlow(e);
        onPointerMove?.(e);
      }}
      className={cn(
        "cursor-glow-btn group inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-brand px-4 text-sm font-medium text-brand-fg shadow-xs transition-all duration-150 hover:bg-brand-hover active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
      {...rest}
    >
      <span>{children}</span>
      {showArrow && (
        <IconArrowRight
          className="h-4 w-4 shrink-0 transition-transform duration-150 group-hover:translate-x-0.5"
          aria-hidden
        />
      )}
    </button>
  );
}

export interface CursorGlowLinkProps extends LinkProps {
  children: ReactNode;
  showArrow?: boolean;
}

export function CursorGlowLink({
  children,
  showArrow = true,
  className,
  onPointerMove,
  ...rest
}: CursorGlowLinkProps) {
  return (
    <Link
      onPointerMove={(e) => {
        updateCursorGlow(e);
        onPointerMove?.(e);
      }}
      className={cn(
        "cursor-glow-btn group inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-brand px-4 text-sm font-medium text-brand-fg shadow-xs transition-all duration-150 hover:bg-brand-hover active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2",
        className,
      )}
      {...rest}
    >
      <span>{children}</span>
      {showArrow && (
        <IconArrowRight
          className="h-4 w-4 shrink-0 transition-transform duration-150 group-hover:translate-x-0.5"
          aria-hidden
        />
      )}
    </Link>
  );
}

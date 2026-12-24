import { useEffect, useRef, useState } from "react";
import { NumberField } from "@base-ui/react/number-field";

export function PageNumberInput({
  label = "Page number",
  page,
  count,
  onNavigate,
}: {
  label?: string;
  page: number;
  count: number;
  onNavigate: (page: number) => void;
}) {
  const [draft, setDraft] = useState<number | null>(page);
  // Only a number being typed is kept: the field follows the page also while it has the keyboard, after Enter.
  const [typing, setTyping] = useState(false);
  const givingUp = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!typing) setDraft(page);
  }, [page, typing]);
  // Whoever types a number means that one, not a digit more of the one shown (115 for 15). It stays selected while it follows the page.
  useEffect(() => {
    if (typing) return;
    // Asked at the last moment: selecting also takes the keyboard, and somebody may have gone on to something else by then.
    const frame = requestAnimationFrame(() => { if (document.activeElement === field.current) field.current?.select(); });
    return () => cancelAnimationFrame(frame);
  }, [draft, typing]);
  function commit(value: number | null) {
    if (givingUp.current) return;
    const next = Math.max(1, Math.min(Math.round(value ?? page), count || 1));
    setDraft(next);
    setTyping(false);
    onNavigate(next);
  }
  return (
    <NumberField.Root
      className="page-input"
      value={draft}
      min={1}
      max={count || 1}
      step={1}
      smallStep={1}
      format={{ maximumFractionDigits: 0, useGrouping: false }}
      onValueChange={setDraft}
      onValueCommitted={commit}
      disabled={!count}
    >
      <NumberField.Input
        ref={field}
        aria-label={label}
        onInput={() => setTyping(true)}
        onBlur={() => setTyping(false)}
        onFocus={(event) => event.currentTarget.select()}
        onMouseDown={(event) => {
          // Safari drops the selection as the button is let go, so the field takes the keyboard itself and the press ends here.
          if (event.button !== 0 || document.activeElement === event.currentTarget) return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit(draft);
            // The field holds what was typed until it loses the keyboard: it is let go and taken back, to follow the pages.
            const input = event.currentTarget;
            input.blur();
            input.focus({ preventScroll: true });
          }
          if (event.key === "Escape") {
            event.preventDefault();
            // The field commits what it holds as it loses the keyboard: that is not to be gone to.
            const input = event.currentTarget;
            givingUp.current = true;
            input.blur();
            givingUp.current = false;
            setDraft(page);
            setTyping(false);
            input.focus({ preventScroll: true });
          }
        }}
      />
      <span aria-hidden="true">/ {count || "—"}</span>
    </NumberField.Root>
  );
}

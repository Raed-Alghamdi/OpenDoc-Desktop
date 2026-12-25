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
  // Whoever types a number means that one, not a digit more of the one shown (115 for 15). So the next digit takes its place,
  // until something is typed or somebody puts the caret into it, with a second click or an arrow key. Decided at the digit
  // itself: by then the selection may be gone, because the pages move on.
  const caret = useRef<"none" | "clicked" | "placed">("none");
  function takePlace(input: HTMLInputElement) {
    if (caret.current !== "placed") input.select();
    caret.current = "placed";
  }
  useEffect(() => {
    if (!typing) setDraft(page);
  }, [page, typing]);
  // It stays selected while it follows the page, so that one sees what the next digit does.
  useEffect(() => {
    if (typing) return;
    caret.current = "none";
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
        onPaste={(event) => {
          // The field takes a pasted number without an input event.
          if (!/\p{Nd}/u.test(event.clipboardData.getData("text/plain"))) return;
          takePlace(event.currentTarget);
          setTyping(true);
        }}
        onFocus={(event) => {
          caret.current = "none";
          event.currentTarget.select();
        }}
        onMouseDown={(event) => {
          if (event.button !== 0) return;
          if (caret.current !== "none" && document.activeElement === event.currentTarget) {
            caret.current = "placed";
            return;
          }
          // Safari drops the selection as the button is let go, so the field takes the keyboard itself and the press ends here.
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.select();
          caret.current = "clicked";
        }}
        onKeyDown={(event) => {
          if (/^(\p{Nd}|Backspace|Delete)$/u.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) takePlace(event.currentTarget);
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") caret.current = "placed";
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

import { draggedItems, variableDrop } from "./treeDrag";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LucideIcon } from "lucide-react";
import { Check, ChevronDown } from "lucide-react";
import type { Project } from "@visink/core";
import type { SuggestResult, Suggestion } from "./suggest";
import { applySuggestion, suggest } from "./suggest";

/** Подсказка в отдельном слое окна: не обрезается панелями и не создаёт полос прокрутки. */
function Tooltip({ label, anchor }: { label: string; anchor: DOMRect }) {
  const width = Math.min(window.innerWidth - 16, Math.max(40, label.length * 6.6 + 16));
  const left = Math.max(8, Math.min(anchor.left + anchor.width / 2 - width / 2, window.innerWidth - width - 8));
  const below = anchor.bottom + 7;
  const top = below + 36 > window.innerHeight ? Math.max(8, anchor.top - 34) : below;
  return createPortal(<div className="tooltip" role="tooltip" style={{ left, top, maxWidth: window.innerWidth - 16 }}>{label}</div>, document.body);
}

export function IconButton({ icon: Icon, label, onClick, disabled, primary, badge, pressed, className = "" }: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  badge?: string | number | boolean;
  pressed?: boolean;
  className?: string;
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const show = (element: HTMLButtonElement) => setAnchor(element.getBoundingClientRect());
  return <>
    <button type="button" className={`icon-btn ${primary ? "primary" : ""} ${className}`} aria-label={label} aria-pressed={pressed} onClick={() => { setAnchor(null); onClick(); }} disabled={disabled} onMouseEnter={(e) => show(e.currentTarget)} onMouseLeave={() => setAnchor(null)} onPointerLeave={() => setAnchor(null)} onFocus={(e) => show(e.currentTarget)} onBlur={() => setAnchor(null)}>
      <Icon size={16} strokeWidth={2} />
      {badge ? <span className="icon-badge">{badge === true ? "" : badge}</span> : null}
    </button>
    {anchor && <Tooltip label={label} anchor={anchor} />}
  </>;
}

// ───────────── размеры панелей ─────────────

export interface PanelSizes {
  left: number;
  dock: number;
}

export interface PanelsOpen {
  showLeft: boolean;
  showDock: boolean;
}

const SIZES_KEY = "visink-panels";
export const DEFAULT_SIZES: PanelSizes = { left: 260, dock: 220 };
export const MIN_SIZES: PanelSizes = { left: 220, dock: 120 };
const MIN_CANVAS = 320;
const MIN_CANVAS_HEIGHT = 200;

const DEFAULT_OPEN: PanelsOpen = { showLeft: true, showDock: true };

function readSizes(): PanelSizes & PanelsOpen {
  try {
    const raw = JSON.parse(localStorage.getItem(SIZES_KEY) ?? "{}");
    return { ...DEFAULT_SIZES, ...DEFAULT_OPEN, ...raw };
  } catch {
    return { ...DEFAULT_SIZES, ...DEFAULT_OPEN };
  }
}

/** Ширина дерева и высота нижней панели — с запоминанием между сессиями. */
export function usePanelSizes() {
  const [sizes, setSizes] = useState<PanelSizes & PanelsOpen>(readSizes);
  useEffect(() => {
    try {
      localStorage.setItem(SIZES_KEY, JSON.stringify(sizes));
    } catch {
      // не запомним — не страшно
    }
  }, [sizes]);

  const clamp = useCallback((next: PanelSizes & PanelsOpen): PanelSizes & PanelsOpen => {
    const left = Math.max(MIN_SIZES.left, Math.min(next.left, window.innerWidth - MIN_CANVAS));
    const dock = Math.max(MIN_SIZES.dock, Math.min(next.dock, window.innerHeight - MIN_CANVAS_HEIGHT));
    return { ...next, left, dock };
  }, []);

  const resize = useCallback((patch: Partial<PanelSizes>) => setSizes((s) => clamp({ ...s, ...patch })), [clamp]);
  const reset = useCallback((key: keyof PanelSizes) => setSizes((s) => clamp({ ...s, [key]: DEFAULT_SIZES[key] })), [clamp]);
  const toggle = useCallback((key: keyof PanelsOpen, open?: boolean) => setSizes((s) => clamp({ ...s, [key]: open ?? !s[key] })), [clamp]);

  // окно стало меньше — ужать панели
  useEffect(() => {
    const onResize = () => setSizes((s) => clamp(s));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [clamp]);

  return { sizes, resize, reset, toggle };
}

/**
 * Полоса между панелями. onDrag получает смещение от начала перетаскивания в пикселях.
 * Двойной щелчок — размер по умолчанию.
 */
export function Splitter({
  direction,
  onDrag,
  onReset,
  className = "",
}: {
  direction: "col" | "row";
  onDrag: (delta: number, start: boolean) => void;
  onReset: () => void;
  className?: string;
}) {
  return (
    <div
      className={`splitter splitter-${direction} ${className}`}
      onDoubleClick={onReset}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const el = e.currentTarget;
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          // указатель уже отпущен — перетаскивание всё равно сработает на этом элементе
        }
        el.classList.add("dragging");
        const origin = direction === "col" ? e.clientX : e.clientY;
        onDrag(0, true);
        const move = (ev: PointerEvent) => onDrag((direction === "col" ? ev.clientX : ev.clientY) - origin, false);
        const up = () => {
          el.classList.remove("dragging");
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
          el.removeEventListener("pointercancel", up);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
      }}
    />
  );
}

// ───────────── выпадающие списки ─────────────

export interface Option<T extends string = string> {
  value: T;
  label: string;
  /** цветной кружок слева (спикеры) */
  color?: string;
  /** серым справа */
  hint?: string;
}

/** Всплывающий список под якорем: портал в body, переворачивается вверх у нижнего края окна. */
export function Popup({ anchor, onClose, children, minWidth = 180 }: { anchor: HTMLElement; onClose: () => void; children: React.ReactNode; minWidth?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number; maxHeight: number }>();
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    const flip = below < 200 && above > below;
    const width = Math.max(r.width, minWidth);
    setPos({
      left: Math.min(r.left, window.innerWidth - width - 8),
      width,
      ...(flip ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
      maxHeight: Math.min(320, flip ? above : below),
    });
  }, [anchor, minWidth]);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as globalThis.Node) && !anchor.contains(e.target as globalThis.Node)) onClose();
    };
    const away = (e: Event) => {
      if (!ref.current?.contains(e.target as globalThis.Node)) onClose();
    };
    document.addEventListener("mousedown", down, true);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("mousedown", down, true);
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", onClose);
    };
  }, [anchor, onClose]);
  if (!pos) return null;
  return createPortal(
    <div ref={ref} className="popup" style={pos} onMouseDown={(e) => e.preventDefault()}>
      {children}
    </div>,
    document.body,
  );
}

export function OptionRow({ option, active, selected, onPick, onHover }: { option: Option; active: boolean; selected: boolean; onPick: () => void; onHover: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <div ref={ref} className={`popup-option ${active ? "active" : ""} ${selected ? "selected" : ""}`} onMouseEnter={onHover} onClick={onPick}>
      {option.color && <span className="swatch" style={{ background: option.color }} />}
      <span className="popup-label">{option.label}</span>
      {option.hint && <span className="popup-hint">{option.hint}</span>}
      {selected && <Check size={14} className="popup-check" />}
    </div>
  );
}

/** Выпадающий список в стиле приложения вместо браузерного select. */
export function Select<T extends string>({
  value,
  options,
  onChange,
  placeholder = "—",
  mono,
  label,
  returnFocus,
  preventPointerFocus,
  popupMinWidth,
}: {
  /** null — у выделенных карточек разные значения */
  value: T | null;
  options: Option<T>[];
  onChange: (v: T) => void;
  placeholder?: string;
  mono?: boolean;
  label?: string;
  returnFocus?: () => void;
  preventPointerFocus?: boolean;
  popupMinWidth?: number;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const current = options.find((o) => o.value === value);
  const show = () => {
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const pick = (o: Option<T>) => {
    setOpen(false);
    if (o.value !== value) onChange(o.value);
    if (returnFocus) returnFocus();
    else button.current?.focus();
  };
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-expanded={open}
        className={`select ${mono ? "mono" : ""} ${open ? "open" : ""}`}
        onPointerDown={(event) => { if (preventPointerFocus && event.button === 0) event.preventDefault(); }}
        onClick={(event) => {
          if (open) {
            close();
            returnFocus?.();
          } else {
            if (preventPointerFocus) event.currentTarget.focus({ preventScroll: true });
            show();
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) return show();
            setActive((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
          } else if (e.key === "Enter" && open) {
            e.preventDefault();
            if (options[active]) pick(options[active]);
          } else if (e.key === "Escape" && open) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
            returnFocus?.();
          } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
            // ввод первых букв — переход к варианту
            const now = Date.now();
            typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : "") + e.key.toLowerCase(), at: now };
            const i = options.findIndex((o) => o.label.toLowerCase().startsWith(typed.current.text));
            if (i >= 0) {
              if (!open) show();
              setActive(i);
            }
          }
        }}
      >
        {current?.color && <span className="swatch" style={{ background: current.color }} />}
        <span className={`select-value ${current ? "" : "muted"}`}>{current ? current.label : value === null ? "— разные —" : placeholder}</span>
        <ChevronDown size={14} className="select-chevron" />
      </button>
      {open && button.current && (
        <Popup anchor={button.current} onClose={close} minWidth={popupMinWidth}>
          {options.map((o, i) => (
            <OptionRow key={o.value} option={o} active={i === active} selected={o.value === value} onPick={() => pick(o)} onHover={() => setActive(i)} />
          ))}
        </Popup>
      )}
    </>
  );
}

/** Поле ввода с подсказками в стиле приложения вместо datalist. */
export function Combobox({
  value,
  options,
  onChange,
  placeholder,
  mono,
}: {
  value: string;
  options: (string | Option)[];
  onChange: (v: string) => void;
  placeholder?: string;
  mono?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const normalized = options.map((option): Option => typeof option === "string" ? { value: option, label: option } : option);
  const q = value.trim().toLowerCase();
  const shown = normalized.filter((option) => !q || (`${option.label} ${option.value} ${option.hint ?? ""}`.toLowerCase().includes(q) && option.value !== value)).slice(0, 50);
  const close = useCallback(() => setOpen(false), []);
  const pick = (option: Option) => {
    onChange(option.value);
    setOpen(false);
  };
  return (
    <>
      <input
        ref={input}
        className={mono ? "mono" : ""}
        value={value}
        placeholder={placeholder}
        spellCheck={!mono}
        autoCapitalize={mono ? "off" : undefined}
        autoCorrect={mono ? "off" : undefined}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => setOpen(true)}
        onBlur={close}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
            if (shown.length) setActive((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length);
          } else if (e.key === "Enter" && open && shown[active]) {
            e.preventDefault();
            pick(shown[active]);
          } else if (e.key === "Escape" && open) {
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {open && shown.length > 0 && input.current && (
        <Popup anchor={input.current} onClose={close}>
          {shown.map((option, i) => (
            <OptionRow key={option.value} option={option} active={i === active} selected={option.value === value} onPick={() => pick(option)} onHover={() => setActive(i)} />
          ))}
        </Popup>
      )}
    </>
  );
}

// ───────────── поле ink-выражения с подсказками ─────────────

/** Поле для условий, действий и кода ink: подсказки по мере ввода и по Ctrl+Space. */
export function CodeInput({
  value,
  onChange,
  project,
  multiline,
  rows = 2,
  extra,
  owner,
  placeholder,
  inputRef,
  className = "",
  onBlur,
  onUnhandledKeyDown,
}: {
  value: string;
  onChange: (v: string) => void;
  project: Project;
  multiline?: boolean;
  rows?: number;
  /** локальные имена — параметры функции */
  extra?: string[];
  owner?: string;
  placeholder?: string;
  inputRef?: React.RefObject<HTMLTextAreaElement & HTMLInputElement>;
  className?: string;
  onBlur?: (e: React.FocusEvent<HTMLTextAreaElement & HTMLInputElement>) => void;
  onUnhandledKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement & HTMLInputElement>) => void;
}) {
  const ownRef = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const ref = inputRef ?? ownRef;
  const [result, setResult] = useState<SuggestResult | null>(null);
  const [active, setActive] = useState(0);
  const update = (text: string, caret: number, forced = false) => {
    setResult(suggest(text, caret, project, { forced, extra, owner }));
    setActive(0);
  };
  const apply = (s: Suggestion) => {
    if (!result) return;
    const next = applySuggestion(value, result, s);
    onChange(next.text);
    setResult(null);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(next.caret, next.caret);
    });
  };
  const close = useCallback(() => setResult(null), []);
  const props = {
    ref,
    className: `mono code-input ${className}`,
    onDragOver: (e: React.DragEvent<HTMLTextAreaElement & HTMLInputElement>) => {
      if (!draggedItems(e.dataTransfer, project)) return;
      e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = variableDrop(e.dataTransfer, project) ? "copy" : "none";
    },
    onDrop: (e: React.DragEvent<HTMLTextAreaElement & HTMLInputElement>) => {
      if (!draggedItems(e.dataTransfer, project)) return;
      e.preventDefault(); e.stopPropagation();
      const name = variableDrop(e.dataTransfer, project); if (!name) return;
      const start = e.currentTarget.selectionStart ?? value.length, end = e.currentTarget.selectionEnd ?? start;
      onChange(value.slice(0, start) + name + value.slice(end)); close();
      requestAnimationFrame(() => { ref.current?.focus(); ref.current?.setSelectionRange(start + name.length, start + name.length); });
    },
    value,
    placeholder,
    spellCheck: false,
    autoCapitalize: "off",
    autoCorrect: "off",
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement & HTMLInputElement>) => {
      onChange(e.target.value);
      update(e.target.value, e.target.selectionStart ?? e.target.value.length);
    },
    onBlur: (e: React.FocusEvent<HTMLTextAreaElement & HTMLInputElement>) => { close(); onBlur?.(e); },
    onClick: close,
    onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement & HTMLInputElement>) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === " " && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        e.stopPropagation();
        update(value, e.currentTarget.selectionStart ?? value.length, true);
        return;
      }
      if (!result) { onUnhandledKeyDown?.(e); return; }
      const n = result.items.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setActive((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        apply(result.items[active]);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setResult(null);
      } else {
        if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) close();
        onUnhandledKeyDown?.(e);
      }
    },
  };
  return (
    <>
      {multiline ? <textarea rows={rows} {...props} /> : <input {...props} />}
      {result && ref.current && (
        <Popup anchor={ref.current} onClose={close}>
          {result.items.map((s, i) => (
            <OptionRow
              key={s.kind + s.insert}
              option={{ value: s.insert, label: s.label, hint: s.hint }}
              active={i === active}
              selected={false}
              onPick={() => apply(s)}
              onHover={() => setActive(i)}
            />
          ))}
        </Popup>
      )}
    </>
  );
}

import { useEffect, useRef, useState } from "react";

export const INITIAL_COLUMNS = [0.03, 0.155, 0.155, 0.36, 0.11, 0.155, 0.035];
const MINIMUM = [0.03, 0.08, 0.08, 0.15, 0.07, 0.08, 0.035];
const MAXIMUM = [0.06, 0.3, 0.3, 0.6, 0.2, 0.3, 0.06];
const LOCALIZATION_COLUMNS = [0.27, 0.43, 0.1, 0.2];
const LOCALIZATION_MINIMUM = [0.15, 0.2, 0.08, 0.12];
const LOCALIZATION_MAXIMUM = [0.5, 0.65, 0.18, 0.4];
const KEY = "visink-table-columns-v2:";

type Config = { initial: number[]; minimum: number[]; maximum: number[] };
const LOGIC_CONFIG = { initial: INITIAL_COLUMNS, minimum: MINIMUM, maximum: MAXIMUM };
const configFor = (scope: string): Config => scope === "localization"
  ? { initial: LOCALIZATION_COLUMNS, minimum: LOCALIZATION_MINIMUM, maximum: LOCALIZATION_MAXIMUM }
  : LOGIC_CONFIG;

function normalize(values: number[], config: Config) {
  const result = config.initial.map((initial, i) => Math.max(config.minimum[i], Math.min(config.maximum[i], Number.isFinite(values[i]) && values[i] > 0 ? values[i] : initial)));
  for (let pass = 0; pass < config.initial.length * 2; pass++) {
    const total = result.reduce((sum, width) => sum + width, 0);
    if (Math.abs(total - 1) < 1e-9) break;
    const grow = total < 1;
    const room = result.map((width, i) => grow ? config.maximum[i] - width : width - config.minimum[i]);
    const available = room.reduce((sum, value) => sum + value, 0);
    if (available < 1e-9) break;
    const change = Math.abs(1 - total);
    for (let i = 0; i < result.length; i++) result[i] = Math.max(config.minimum[i], Math.min(config.maximum[i], result[i] + (grow ? change : -change) * room[i] / available));
  }
  return result;
}

function resize(widths: number[], index: number, requested: number, config: Config) {
  const neighbor = index + 1;
  if (index < 0 || neighbor >= widths.length || !Number.isFinite(requested)) return [...widths];
  const pair = widths[index] + widths[neighbor];
  const minimum = Math.max(config.minimum[index], pair - config.maximum[neighbor]);
  const maximum = Math.min(config.maximum[index], pair - config.minimum[neighbor]);
  const value = Math.max(minimum, Math.min(maximum, requested));
  return widths.map((width, i) => i === index ? value : i === neighbor ? pair - value : width);
}

export function normalizeColumns(values: number[]) {
  return normalize(values, LOGIC_CONFIG);
}

export function resizeColumns(widths: number[], index: number, requested: number) {
  return resize(widths, index, requested, LOGIC_CONFIG);
}

function read(scope: string) {
  const config = configFor(scope);
  try {
    const raw = JSON.parse(localStorage.getItem(KEY + scope) ?? "null");
    if (Array.isArray(raw) && raw.length === config.initial.length) return normalize(raw, config);
  } catch { /* Use defaults if storage is unavailable. */ }
  return [...config.initial];
}

export function useTableColumns(scope: "entity" | "global" | "localization") {
  const config = configFor(scope);
  const [widths, setWidths] = useState(() => read(scope));
  const container = useRef<HTMLDivElement>(null);
  const drag = useRef<{ index: number; x: number; widths: number[] } | null>(null);
  useEffect(() => { try { localStorage.setItem(KEY + scope, JSON.stringify(widths)); } catch { /* Local preference only. */ } }, [scope, widths]);
  const resizeTo = (index: number, width: number) => setWidths((old) => resize(old, index, width, config));
  const availableWidth = () => container.current?.querySelector("table")?.clientWidth ?? 0;
  const handle = (index: number, label: string) => <span className="column-resizer" role="separator" tabIndex={0} aria-orientation="vertical" aria-label={`Ширина: ${label}`} aria-valuemin={Math.round(config.minimum[index] * 100)} aria-valuemax={Math.round(config.maximum[index] * 100)} aria-valuenow={Math.round(widths[index] * 100)}
    onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); drag.current = { index, x: e.clientX, widths: [...widths] }; }}
    onPointerMove={(e) => { const d = drag.current; const available = availableWidth(); if (d?.index === index && available > 0) setWidths(resize(d.widths, index, d.widths[index] + (e.clientX - d.x) / available, config)); }}
    onPointerUp={(e) => { drag.current = null; if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }}
    onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}
    onDoubleClick={() => resizeTo(index, config.initial[index])}
    onKeyDown={(e) => {
      const available = availableWidth();
      if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && available > 0) { e.preventDefault(); resizeTo(index, widths[index] + (e.key === "ArrowLeft" ? -10 : 10) / available); }
      if (e.key === "Home") { e.preventDefault(); resizeTo(index, config.initial[index]); }
    }} />;
  return { widths, handle, container };
}

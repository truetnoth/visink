import { useCallback, useMemo, useRef, useState } from "react";
import { localizationCatalog, type LocalizationStatus, type LocalizationValue, type Project } from "@visink/core";
import { OptionRow, Popup, Select } from "./ui";
import { useStore } from "./store";
import { DataTable } from "./DataTable";

const LOCALES: [string, string][] = [
  ["en", "English"], ["ru", "Русский"], ["uk", "Українська"], ["be", "Беларуская"], ["kk", "Қазақша"],
  ["de", "Deutsch"], ["fr", "Français"], ["es", "Español"], ["it", "Italiano"], ["pt-BR", "Português (Brasil)"],
  ["pt-PT", "Português (Portugal)"], ["pl", "Polski"], ["cs", "Čeština"], ["tr", "Türkçe"], ["ja", "日本語"],
  ["ko", "한국어"], ["zh-CN", "简体中文"], ["zh-TW", "繁體中文"], ["ar", "العربية"], ["hi", "हिन्दी"],
  ["nl", "Nederlands"], ["sv", "Svenska"], ["no", "Norsk"], ["da", "Dansk"], ["fi", "Suomi"],
];

function localeName(project: Project, locale: string) {
  return LOCALES.find(([code]) => code === locale)?.[1] ?? locale;
}

function canonicalLocale(value: string) {
  try {
    return Intl.getCanonicalLocales(value.trim())[0] ?? null;
  } catch {
    return null;
  }
}

function LocalePicker({ project, value, source, onChange }: { project: Project; value: string; source: string; onChange: (locale: string) => void }) {
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const close = useCallback(() => setQuery(null), []);
  const options = useMemo(() => {
    const known = new Set(LOCALES.map(([code]) => code));
    const extra = project.settings.languages.filter((locale) => !known.has(locale)).map((locale): [string, string] => [locale, locale]);
    return [...LOCALES, ...extra].filter(([code]) => canonicalLocale(code) !== canonicalLocale(source)).map(([code, label]) => ({ value: code, label: `${label} · ${code}` }));
  }, [project.settings.languages, source]);
  const normalized = query?.trim() ?? "";
  const customCode = canonicalLocale(normalized);
  const custom = customCode && customCode !== canonicalLocale(source) && !options.some((option) => canonicalLocale(option.value) === customCode)
    ? [{ value: customCode, label: `Добавить локаль ${customCode}` }]
    : [];
  const filtered = [...custom, ...options.filter((option) => `${option.label} ${option.value}`.toLowerCase().includes(normalized.toLowerCase()))];
  const pick = (locale: string) => {
    onChange(locale);
    setQuery(null);
    input.current?.blur();
  };
  return <>
    <input ref={input} className="locale-picker" aria-label="Язык перевода" value={query ?? `${localeName(project, value)} · ${value}`} placeholder="Найти язык или код…" onFocus={(event) => { setQuery(""); setActive(0); event.currentTarget.select(); }} onChange={(event) => { setQuery(event.target.value); setActive(0); }} onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); close(); input.current?.blur(); }
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (filtered.length) setActive((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + filtered.length) % filtered.length);
      } else if (event.key === "Enter" && filtered[active]) {
        event.preventDefault();
        pick(filtered[active].value);
      }
    }} />
    {query !== null && input.current && <Popup anchor={input.current} onClose={close} minWidth={260}>
      {filtered.map((option, index) => <OptionRow key={option.value} option={option} active={index === active} selected={option.value === value} onHover={() => setActive(index)} onPick={() => pick(option.value)} />)}
      {!filtered.length && <div className="popup-option muted">Введите код локали, например en-GB</div>}
    </Popup>}
  </>;
}

function textRows(text: string) {
  return Math.max(2, Math.min(10, text.split("\n").length));
}

export function LocalizationScreen() {
  const project = useStore((state) => state.project)!;
  const localization = project.localization ?? { sourceLocale: project.settings.languages[0] ?? "ru", translations: {} };
  const [locale, setLocale] = useState(() => Object.keys(localization.translations).find((item) => item !== localization.sourceLocale) ?? (localization.sourceLocale === "en" ? "ru" : "en"));
  const [query, setQuery] = useState("");
  const catalog = useMemo(() => localizationCatalog(project), [project]);
  const rows = catalog.filter((entry) => `${entry.source} ${entry.key}`.toLowerCase().includes(query.trim().toLowerCase()));
  const translations = localization.translations[locale] ?? {};
  const chooseLocale = (next: string) => {
    const canonical = canonicalLocale(next);
    if (!canonical || canonical === canonicalLocale(localization.sourceLocale)) return;
    setLocale(canonical);
    if (project.settings.languages.includes(canonical) && project.localization?.translations[canonical]) return;
    useStore.getState().edit((draft) => {
      draft.localization ??= { sourceLocale: localization.sourceLocale, translations: {} };
      draft.localization.translations[canonical] ??= {};
      if (!draft.settings.languages.includes(canonical)) draft.settings.languages.push(canonical);
    });
  };
  const update = (key: string, patch: Partial<LocalizationValue>) => {
    useStore.getState().edit((draft) => {
      draft.localization ??= { sourceLocale: localization.sourceLocale, translations: {} };
      const values = draft.localization.translations[locale] ??= {};
      const current = values[key] ?? { text: "", status: "draft" as const };
      values[key] = { ...current, ...patch };
      if (!draft.settings.languages.includes(locale)) draft.settings.languages.push(locale);
    });
  };
  return <div className="screen-scroll localization-screen"><div className="screen-content">
    <div className="screen-title"><div><h2>Локализация</h2><p>Исходная локаль: {localeName(project, localization.sourceLocale)} · {localization.sourceLocale}</p></div><div className="localization-locale"><LocalePicker project={project} value={locale} source={localization.sourceLocale} onChange={chooseLocale} /></div></div>
    <div className="localization-tools"><input aria-label="Поиск текста" placeholder="Поиск по тексту и стабильному ключу…" value={query} onChange={(event) => setQuery(event.target.value)} /><span className="muted">{rows.length} из {catalog.length}</span></div>
    <DataTable scope="localization" className="localization-table" headers={["Оригинал", `Перевод · ${locale}`, "Статус", "Комментарии"]} empty={!rows.length && <div className="empty-table">{catalog.length ? "Ничего не найдено" : "В проекте пока нет текстовых полей"}</div>}>
      {rows.map((entry) => {
          const value = translations[entry.key] ?? { text: "", status: "draft" as LocalizationStatus, comment: undefined };
          return <tr key={entry.key} data-localization-key={entry.key}>
            <td><textarea readOnly rows={textRows(entry.source)} aria-label={`Оригинал: ${entry.key}`} value={entry.source} /><div className="localization-key mono" title={entry.key}>{entry.key}</div></td>
            <td><textarea rows={textRows(value.text || entry.source)} aria-label={`Перевод: ${entry.key}`} placeholder="Введите перевод" value={value.text} onChange={(event) => update(entry.key, { text: event.target.value })} /></td>
            <td><Select<LocalizationStatus> value={value.status} options={[{ value: "draft", label: "Черновик" }, { value: "ready", label: "Готово" }]} onChange={(status) => update(entry.key, { status })} /></td>
            <td><textarea rows={2} aria-label={`Комментарий: ${entry.key}`} placeholder="Комментарий" value={value.comment ?? ""} onChange={(event) => update(entry.key, { comment: event.target.value || undefined })} /></td>
          </tr>;
      })}
    </DataTable>
    <p className="muted localization-export-note">При сохранении и сборке создаётся <span className="mono">localization.export.json</span>. Ключи реплик совпадают с их тегами <span className="mono"># id</span>. Варианты имеют отдельные ключи и теги до выбора.</p>
  </div></div>;
}

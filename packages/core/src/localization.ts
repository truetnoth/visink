import type { Canvas, Card, Project } from "./model";
import { canvasLocations, isPlayerCard } from "./project";

export type LocalizationKind = "line" | "choice" | "card" | "note" | "canvas" | "entity" | "variable" | "list" | "function" | "set";

export interface LocalizationSource {
  key: string;
  source: string;
  kind: LocalizationKind;
  field: string;
  /** Existing runtime line id from the Ink # id tag and manifest.lines. */
  lineId?: string;
  canvas?: string;
  card?: string;
}

export const choiceTextKey = (lineId: string) => `${lineId}.menuText`;

export function renameLocalizationKey(project: Project, from: string, to: string) {
  if (from === to) return;
  for (const values of Object.values(project.localization?.translations ?? {})) {
    if (!Object.hasOwn(values, from)) continue;
    if (!Object.hasOwn(values, to)) values[to] = values[from];
    delete values[from];
  }
}

function cardLocalizationKey(card: Card, lineId: string, field: string) {
  return field === "text" && card.type === "line" ? lineId : field === "menuText" ? choiceTextKey(lineId) : `${lineId}.${field}`;
}

export function renameCardLocalization(project: Project, canvas: Canvas, card: Card, toPrefix: string) {
  const from = `${canvas.legacyId ?? canvas.id}.${card.id}`;
  if (from === toPrefix) return;
  for (const [field] of cardFields(card, isPlayerCard(project, card))) {
    renameLocalizationKey(project, cardLocalizationKey(card, from, field), cardLocalizationKey(card, toPrefix, field));
  }
}

export function renameCanvasLocalization(project: Project, canvas: Canvas, toId: string) {
  if (canvas.legacyId || canvas.id === toId) return;
  for (const card of canvas.cards) renameCardLocalization(project, canvas, card, `${toId}.${card.id}`);
  for (const note of canvas.notes) renameLocalizationKey(project, `${canvas.id}.note.${note.id}.text`, `${toId}.note.${note.id}.text`);
}

function cardFields(card: Card, player: boolean): [field: string, value: string | undefined][] {
  const fields: [string, string | undefined][] = [];
  if (card.type === "line") {
    fields.push(["text", card.text]);
    if (player) fields.push(["menuText", card.menuText || card.text]);
    fields.push(["stageDirection", card.stageDirection]);
  }
  if (card.type === "hub" || card.type === "flow") fields.push(["text", card.text]);
  if (card.type === "flow") fields.push(["description", card.description]);
  fields.push(["note", card.note]);
  return fields;
}

/** Author-facing text keyed by persistent object ids rather than by the text itself. */
export function localizationCatalog(project: Project): LocalizationSource[] {
  const out: LocalizationSource[] = [];
  const add = (entry: LocalizationSource) => {
    if (entry.source.trim()) out.push(entry);
  };
  for (const { canvas, parent } of canvasLocations(project)) {
    const address = canvas.legacyId ?? canvas.id;
    if (!parent) add({ key: `${address}.title`, source: canvas.title, kind: "canvas", field: "title", canvas: canvas.id });
    for (const card of canvas.cards) {
      const lineId = `${address}.${card.id}`;
      for (const [field, value] of cardFields(card, isPlayerCard(project, card))) {
        if (value == null) continue;
        const runtimeField = card.type === "line" && (field === "text" || field === "menuText");
        const key = cardLocalizationKey(card, lineId, field);
        add({
          key,
          source: value,
          kind: field === "menuText" ? "choice" : card.type === "line" && runtimeField ? "line" : "card",
          field,
          ...(card.type === "line" ? { lineId } : {}),
          canvas: canvas.id,
          card: card.id,
        });
      }
    }
    for (const note of canvas.notes) add({ key: `${address}.note.${note.id}.text`, source: note.text, kind: "note", field: "text", canvas: canvas.id });
  }
  for (const entity of project.entities) {
    add({ key: `entity.${entity.id}.name`, source: entity.name, kind: "entity", field: "name" });
    if (entity.description) add({ key: `entity.${entity.id}.description`, source: entity.description, kind: "entity", field: "description" });
  }
  const logic = [
    ["variable", project.variables.vars],
    ["list", project.variables.lists],
    ["function", project.variables.functions],
  ] as const;
  for (const [kind, items] of logic) for (const item of items) {
    if (item.description) add({ key: `${kind}.${item.owner ?? "global"}.${item.name}.description`, source: item.description, kind, field: "description" });
  }
  for (const set of project.variables.sets ?? []) {
    if (set.description) add({ key: `set.${set.id}.description`, source: set.description, kind: "set", field: "description" });
  }
  return [...new Map(out.map((entry) => [entry.key, entry])).values()].sort((a, b) => a.key.localeCompare(b.key));
}

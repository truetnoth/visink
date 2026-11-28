import type { Canvas, Card, Link, Project, Variable } from "@visink/core";
import { namespaceName, qualifiedName, namespaceError, flowCards, isPlayerCard, isValidInkName, stableStringify, canvasLocations, prepareProject, isBoundaryCard, cardLocalNames, choiceTextKey, localizationCatalog } from "@visink/core";
import { escapeInkText, escapeTagValue, mapInkTextExpressions } from "./escape";

export { escapeInkText, escapeTagValue, mapInkTextExpressions } from "./escape";

export type Severity = "error" | "warning";

export interface Diagnostic {
  severity: Severity;
  code: string;
  message: string;
  /** ключ файла в project.canvases */
  canvas?: string;
  card?: string;
  /** стрелка, в логике которой ошибка */
  link?: LinkRef;
  /** функция, в теле которой ошибка */
  func?: string;
  funcOwner?: string;
}

export interface LinkRef {
  from: string;
  to: string;
  port?: "yes" | "no";
}

/** Откуда взялась строка ink: карточка (и стрелка) файла или функция в globals.ink. */
export interface LineRef {
  canvas?: string;
  card?: string;
  link?: LinkRef;
  func?: string;
  funcOwner?: string;
}

export interface CompiledCanvas {
  key: string;
  file: string;
  text: string;
  /** lineMap[номер строки − 1] → карточка, из которой строка получена */
  lineMap: (LineRef | null)[];
  /** ink каждой карточки отдельно — для превью в панели свойств */
  cardInk: Record<string, string>;
}

export interface Manifest {
  version: 1;
  start: string | null;
  canvases: {
    id: string;
    title: string;
    file: string;
    entries: { name: string; path: string }[];
  }[];
  /** функции, которые игра должна привязать (BindExternalFunction) */
  externals: { name: string; params: string[]; description?: string; owner?: string; sourceName?: string }[];
  characters: {
    id: string;
    name: string;
    inkName: string;
    color: string;
    portrait?: string;
    isPlayer?: boolean;
  }[];
  lines: Record<string, { canvas: string; card: string; speaker?: string; text: string; emotion?: string }>;
  /** choice key = its # id tag; line = key of the selected line in lines */
  choices: Record<string, { line: string; canvas: string; card: string; text: string }>;
}

export interface BuildResult {
  files: Map<string, string>;
  lineMaps: Map<string, (LineRef | null)[]>;
  canvases: Record<string, CompiledCanvas>;
  diagnostics: Diagnostic[];
  manifest: Manifest;
}

const HEADER = "// Сгенерировано Visink — не править вручную, правки пропадут при следующей сборке.";

export const INK_BUILTINS = [
  "RANDOM", "SEED_RANDOM", "CHOICE_COUNT", "TURNS", "TURNS_SINCE", "READ_COUNT",
  "INT", "FLOOR", "FLOAT", "POW", "MIN", "MAX",
  "LIST_COUNT", "LIST_MIN", "LIST_MAX", "LIST_ALL", "LIST_INVERT", "LIST_RANDOM", "LIST_VALUE", "LIST_RANGE",
];

/** Условие на входе в карточку. У карточки «условие» поле condition — это её вопрос, а не вход. */
function gateOf(card: Card): string {
  if (card.type === "condition") return "";
  return card.condition?.trim() ?? "";
}

export function actionLines(action: string | undefined): string[] {
  if (!action) return [];
  return action
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (l.startsWith("~") ? l : `~ ${l}`));
}

function sortLinks(links: Link[]): Link[] {
  return [...links].sort((a, b) => a.order - b.order || a.to.localeCompare(b.to));
}

class Emitter {
  lines: string[] = [];
  map: (LineRef | null)[] = [];
  push(line: string, ref: LineRef | null = null) {
    this.lines.push(line);
    this.map.push(ref);
  }
}

export function stitchName(card: Card): string {
  return card.id;
}

export const scopedInkName = (owner: string | undefined, name: string, project?: Project) => owner ? `${project ? namespaceName(project, owner) : owner}__${name}` : name;

export function isLegacyRoot(project: Project, canvas: Canvas): boolean {
  if (!canvas.legacyId) return false;
  const location = canvasLocations(project).find((x) => x.canvas === canvas || x.canvas.id === canvas.id);
  return location?.parent?.canvas.legacyId !== canvas.legacyId;
}

/** Внешний файл остаётся main.ink; внутренний knot уступает имя старой глобальной переменной/функции main. */
export function runtimeCanvasId(project: Project, canvas: Canvas): string {
  if (canvas.id !== "main") return canvas.id;
  const globals = [...project.variables.vars, ...project.variables.lists, ...project.variables.functions].filter((item) => !item.owner);
  if (!globals.some((item) => item.name === "main")) return "main";
  const used = new Set([...globals.map((item) => item.name), ...canvasLocations(project).map((x) => x.canvas.id)]);
  let id = "__visink_main";
  for (let n = 2; used.has(id); n++) id = `__visink_main_${n}`;
  return id;
}

function replaceLogicToken(text: string, from: string, to: string): string {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?<![\\w.])${escaped}(?![\\w])`, "g");
  return text.split(/("(?:[^"\\]|\\.)*")/).map((part, i) => i % 2 ? part : part.replace(re, to)).join("");
}

function replaceImplicitInput(text: string, to: string): string {
  return text.split(/("(?:[^"\\]|\\.)*")/).map((part, i) => i % 2 ? part : part.replace(/(?<![\w.])input(?![\w])(?!\s*\()/g, to)).join("");
}

/** Переводит редакторские ссылки на свойства персонажей в глобальные имена Ink. */
export function compileLogic(project: Project, text: string, owner?: string, params: string[] = []): string {
  const owned = [...project.variables.vars, ...project.variables.lists, ...project.variables.functions].filter((x) => x.owner);
  let out = text;
  for (const item of owned) out = replaceLogicToken(out, qualifiedName(project, item), scopedInkName(item.owner, item.name, project));
  if (owner) {
    for (const item of owned.filter((x) => x.owner === owner && !params.includes(x.name))) {
      out = replaceLogicToken(out, item.name, scopedInkName(owner, item.name, project));
    }
  }
  return out;
}

function inputStitchName(card: Card) {
  return `__visink_inputs_${card.id}`;
}

function inputParamName(card: Card, name: string) {
  return `__visink_${card.id}_${name}`;
}

function compileCardLogic(project: Project, text: string | undefined, card?: Card) {
  if (text == null) return undefined;
  let out = compileLogic(project, text);
  if (card) {
    for (const input of card.inputs ?? []) out = replaceLogicToken(out, input.name, inputParamName(card, input.name));
    if (!card.inputs?.some((input) => input.name === "input")) out = replaceImplicitInput(out, inputParamName(card, "input"));
  }
  return out;
}

/** Явный «Вход» — единственное начало knot. */
export function rootCard(canvas: Canvas): Card | undefined {
  return canvas.cards.find((c) => c.type === "entry");
}

function isTextExpression(expression: string, knownNames: Set<string>) {
  const keywords = new Set(["and", "or", "not", "mod", "true", "false"]);
  const token = /\s+|"(?:[^"\\]|\\.)*"|[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*|\d+(?:\.\d+)?|<=|>=|==|!=|&&|\|\||[+\-*/%()<>!,]/y;
  let index = 0;
  let hasValue = false;
  let previousValue = false;
  while (index < expression.length) {
    token.lastIndex = index;
    const match = token.exec(expression);
    if (!match) return false;
    index = token.lastIndex;
    const text = match[0];
    if (/^\s+$/.test(text)) continue;
    let value = /^["\d]/.test(text);
    if (/^[A-Za-z_]/.test(text)) {
      if (!knownNames.has(text) && !keywords.has(text)) return false;
      value = !["and", "or", "not", "mod"].includes(text);
    }
    if (value && previousValue) return false;
    if (value) hasValue = true;
    previousValue = value;
    if (text === "(" || text === ")" || text === ",") previousValue = false;
  }
  return hasValue;
}

function projectTextNames(project: Project) {
  return new Set([
    ...INK_BUILTINS,
    ...[...project.variables.vars, ...project.variables.lists, ...project.variables.functions].map((item) => qualifiedName(project, item)),
    ...project.variables.lists.flatMap((list) => list.items.map((item) => `${qualifiedName(project, list)}.${item}`)),
  ]);
}

export function isStoryTextExpression(project: Project, expression: string, localNames: string[] = []) {
  const names = projectTextNames(project);
  for (const name of localNames) names.add(name);
  return isTextExpression(expression, names);
}

/** Применяет правку только к распознанным шаблонам реплик, не экранируя остальной текст. */
export function mapStoryText(
  project: Project,
  text: string,
  transform: (expression: string) => string,
  options: { localNames?: string[]; onReplace?: (range: { start: number; end: number }, replacement: string) => void } = {},
) {
  if (!text.includes("{")) return text;
  const names = projectTextNames(project);
  for (const name of options.localNames ?? []) names.add(name);
  return mapInkTextExpressions(text, (expression, range) => {
    if (!isTextExpression(expression, names)) return null;
    const next = transform(expression);
    if (next === expression) return null;
    const replacement = `{${next}}`;
    options.onReplace?.(range, replacement);
    return replacement;
  });
}

/** Ищет технический или прежний корневой адрес "canvas", "canvas.entry" или "canvas.cardId". */
export function resolveTarget(project: Project, target: string): string | null {
  const [canvasId, sub] = target.trim().split(".", 2);
  const location = canvasLocations(project).find(({ canvas }) => canvas.id === canvasId || canvas.legacyId === canvasId && isLegacyRoot(project, canvas));
  if (!location) return null;
  const canvas = location.canvas;
  const addressId = canvas.legacyId === canvasId ? canvasId : runtimeCanvasId(project, canvas);
  if (!sub) return addressId;
  const legacyFamily = isLegacyRoot(project, canvas);
  const descendants = (root: Canvas): Card[] => root.cards.flatMap((card) => [card, ...(card.flow && card.flow.legacyId === canvas.legacyId ? descendants(card.flow) : [])]);
  const cards = legacyFamily ? descendants(canvas) : canvas.cards;
  const name = sub.startsWith("entry_") ? sub.slice(6) : sub;
  if (cards.some((c) => c.entry === name)) return `${addressId}.entry_${name}`;
  const card = cards.find((c) => c.id === sub);
  if (card) return `${addressId}.${stitchName(card)}`;
  return null;
}

export function compileCanvas(project: Project, key: string, source: Canvas, diagnostics: Diagnostic[] = []): CompiledCanvas {
  const location = canvasLocations(project).find((x) => x.canvas === source || x.canvas.id === source.id);
  const compile = (text: string | undefined) => text == null ? undefined : compileLogic(project, text);
  const textNames = projectTextNames(project);
  const sourceById = new Map(source.cards.map((card) => [card.id, card]));
  const linkSource = (card: Card | undefined) => card?.type === "flow" ? undefined : card;
  const storyText = (text: string, card?: Card, bindings: Record<string, string> = {}) => {
    const locals = card ? cardLocalNames(card) : [];
    const names = new Set([...textNames, ...locals]);
    return escapeInkText(text, (expression) => {
      if (!isTextExpression(expression, names)) return null;
      let compiled = compileLogic(project, expression);
      for (const name of locals) {
        const replacement = bindings[name] ?? (card ? inputParamName(card, name) : name);
        compiled = name === "input" && !card?.inputs?.some((input) => input.name === "input")
          ? replaceImplicitInput(compiled, replacement)
          : replaceLogicToken(compiled, name, replacement);
      }
      return compiled;
    });
  };
  const canvas: Canvas = {
    ...source,
    id: runtimeCanvasId(project, source),
    cards: source.cards.map((card) => ({ ...card, condition: compileCardLogic(project, card.condition, card), action: compileCardLogic(project, card.action, card), ...(card.type === "ink" ? { text: compileCardLogic(project, card.text, card) } : {}) })),
    links: source.links.map((link) => {
      const card = linkSource(sourceById.get(link.from));
      return { ...link, condition: compileCardLogic(project, link.condition, card), action: compileCardLogic(project, link.action, card), input: compileCardLogic(project, link.input, sourceById.get(link.from)) };
    }),
  };
  const seenCards = new Set<string>();
  for (const card of canvas.cards) {
    if (seenCards.has(card.id)) diagnostics.push({ severity: "error", code: "duplicate-card", canvas: key, card: card.id, message: `Id карточки «${card.id}» повторяется во вложенных потоках` });
    seenCards.add(card.id);
  }
  const byId = new Map(canvas.cards.map((c) => [c.id, c]));
  const outgoing = new Map<string, Link[]>();
  for (const link of canvas.links) {
    if (!outgoing.has(link.from)) outgoing.set(link.from, []);
    outgoing.get(link.from)!.push(link);
  }
  for (const [k, v] of outgoing) outgoing.set(k, sortLinks(v));

  const inputValue = (input: NonNullable<Card["inputs"]>[number], args?: Link["args"], sourceCard?: Card, implicit?: string) =>
    (input.name === "input" && implicit?.trim() ? compileCardLogic(project, implicit.trim(), sourceCard) : undefined)
      ?? compileCardLogic(project, args?.[input.name]?.trim() || undefined, linkSource(sourceCard))
      ?? (input.type === "string" ? JSON.stringify(String(input.default)) : varLiteral(input));
  const usesImplicitInput = (owner: Canvas, card: Card) => {
    if (card.inputs?.some((input) => input.name === "input")) return false;
    const usesToken = (text: string | undefined) => !!text && replaceImplicitInput(text, inputParamName(card, "input")) !== text;
    if ([card.condition, card.action, card.type === "ink" ? card.text : undefined].some(usesToken)) return true;
    if (owner.links.filter((link) => link.from === card.id).flatMap((link) => [link.condition, link.action, link.input, ...Object.values(link.args ?? {})]).some(usesToken)) return true;
    for (const text of [card.type === "line" ? card.text : undefined, card.type === "line" ? card.menuText : undefined]) {
      if (!text) continue;
      let used = false;
      mapInkTextExpressions(text, (expression) => {
        if (isTextExpression(expression, new Set([...textNames, "input"])) && usesToken(expression)) used = true;
        return null;
      });
      if (used) return true;
    }
    return false;
  };
  const implicitInputs = new Map(source.cards.map((card) => [card.id, usesImplicitInput(source, card)]));
  const defaultInput = [...project.variables.vars, ...project.variables.lists].some((item) => !item.owner && item.name === "input") ? "input" : '""';
  const inputCall = (card: Card, link?: Link, bindings: Record<string, string> = {}, sourceCard?: Card, implicit = implicitInputs.get(card.id)) => {
    const values = (card.inputs ?? []).map((input) => bindings[input.name] ?? inputValue(input, link?.args, sourceCard, link?.input));
    if (implicit) values.push(bindings.input ?? compileCardLogic(project, link?.input?.trim() || undefined, sourceCard) ?? defaultInput);
    return values.length ? `(${values.join(", ")})` : "";
  };

  type OptionRoute = {
    option: Card;
    args?: Record<string, string>;
    canvas: Canvas;
    optionGate: string;
    gates: string[];
    inputLink?: Link;
    inputSource?: Card;
    actions: { canvas: string; card: string; action?: string; link?: LinkRef }[];
  };
  const linksFrom = (sourceCanvas: Canvas, id: string): Link[] => sourceCanvas === source
    ? outgoing.get(id) ?? []
    : sortLinks(sourceCanvas.links.filter((l) => l.from === id)).map((l) => {
      const from = sourceCanvas.cards.find((card) => card.id === l.from);
      return { ...l, condition: compileCardLogic(project, l.condition, from), action: compileCardLogic(project, l.action, from), input: compileCardLogic(project, l.input, from) };
    });
  const hasTransitivePayload = (link: Link, target: Card, owner: Canvas) => !isPlayerCard(project, target)
    && (!!target.inputs?.length || !!Object.keys(link.args ?? {}).length || (owner === source ? implicitInputs.get(target.id) : usesImplicitInput(owner, target)));
  /** Не null только для маршрута, который целиком состоит из вложенностей/хабов и вариантов игрока. */
  const collectOptions = (sourceCanvas: Canvas, target: Card, seen = new Set<string>(), transparent = false, inputLink?: Link, inputSource?: Card): OptionRoute[] | null => {
    const gate = target.type === "condition" ? "" : compileCardLogic(project, target.condition, target)?.trim() || "";
    if (isPlayerCard(project, target)) return [{ option: target, canvas: sourceCanvas, optionGate: gate, gates: [], inputLink, inputSource, actions: [] }];
    if (target.type !== "flow" && (target.type !== "hub" && target.type !== "entry" || !transparent)) return null;
    const key = `${sourceCanvas.id}.${target.id}`;
    if (seen.has(key)) return null;
    const nextSeen = new Set(seen).add(key);
    const nextCanvas = target.type === "flow" ? target.flow : sourceCanvas;
    const next = target.type === "flow" ? target.flow && rootCard(target.flow) : target;
    if (!nextCanvas || !next) return null;
    const links = linksFrom(nextCanvas, next.id);
    if (!links.length) return null;
    const targetAction = compileCardLogic(project, target.action, target)?.trim();
    const prefix: OptionRoute["actions"] = targetAction ? [{ canvas: sourceCanvas.id, card: target.id, action: targetAction }] : [];
    const out: OptionRoute[] = [];
    for (const link of links) {
      const nextTarget = nextCanvas.cards.find((c) => c.id === link.to);
      if (!nextTarget || hasTransitivePayload(link, nextTarget, nextCanvas)) return null;
      const routes = collectOptions(nextCanvas, nextTarget, nextSeen, true, link.input?.trim() ? link : inputLink, link.input?.trim() ? target : inputSource);
      if (!routes) return null;
      const linkGate = compile(link.condition)?.trim() || "";
      const linkRef = { from: link.from, to: link.to, ...(link.port ? { port: link.port } : {}) };
      for (const route of routes) out.push({
        ...route,
        args: link.args ?? route.args,
        gates: [...(gate ? [gate] : []), ...(linkGate ? [linkGate] : []), ...route.gates],
        actions: [
          ...prefix,
          ...(link.action?.trim() ? [{ canvas: nextCanvas.id, card: target.id, action: link.action, link: linkRef }] : []),
          ...route.actions,
        ],
      });
    }
    return out.length ? out : null;
  };

  const diag = (severity: Severity, code: string, message: string, card?: string) =>
    diagnostics.push({ severity, code, message, canvas: key, card });

  const divert = (id: string, from: Card, link?: Link, bindings?: Record<string, string>): string => {
    const target = byId.get(id);
    if (!target) {
      diag("error", "broken-link", `Стрелка ведёт на несуществующую карточку ${id}`, from.id);
      return "-> DONE";
    }
    return `-> ${target.inputs?.length || implicitInputs.get(target.id) ? inputStitchName(target) : stitchName(target)}${inputCall(target, link, bindings, from)}`;
  };

  /** Строка ink; card и link — куда показывать ошибки в ней (по умолчанию — на текущую карточку). */
  type Out = string | { text: string; canvas?: string; card?: string; link?: LinkRef };

  const refOf = (l: Link): LinkRef => ({ from: l.from, to: l.to, ...(l.port ? { port: l.port } : {}) });
  const linkCond = (l: Link) => l.condition?.trim() ?? "";
  const both = (a: string, b: string) => (a && b ? `(${a}) and (${b})` : a || b);
  const bindGate = (target: Card, condition: string, values: Record<string, string>) =>
    Object.entries(values).reduce((text, [name, value]) => replaceLogicToken(text, inputParamName(target, name), value), condition);
  /** Действие стрелки строками с отступом — внутри выбора или ветки. */
  const linkActions = (l: Link, from: Card): Out[] =>
    actionLines(l.action).map((text) => ({ text: `    ${text}`, card: from.id, link: refOf(l) }));

  const routing = (card: Card, links = outgoing.get(card.id) ?? []): Out[] => {
    if (!links.length) return ["-> DONE"];
    if (card.type === "entry" && links.length === 1 && links[0].direct) {
      return [...actionLines(links[0].action).map((text) => ({ text, card: card.id, link: refOf(links[0]) })), divert(links[0].to, card, links[0])];
    }
    const pairs = links.flatMap((l) => {
      const t = byId.get(l.to);
      return t ? [{ l, t, routes: hasTransitivePayload(l, t, source) ? null : collectOptions(source, t, new Set(), false, l, card) }] : [];
    });
    if (!pairs.length) return [divert(links[0].to, card, links[0])];
    const players = pairs.flatMap(({ l, t, routes }) => routes?.map((route) => ({ l, t, route })) ?? []);
    const condOf = ({ l, t }: { l: Link; t: Card }) => both(gateOf(t), linkCond(l));
    const localGate = (target: Card) => (target.inputs ?? []).some((input) =>
      replaceLogicToken(gateOf(target), inputParamName(target, input.name), "0") !== gateOf(target))
      || !!implicitInputs.get(target.id) && replaceLogicToken(gateOf(target), inputParamName(target, "input"), "0") !== gateOf(target);
    // A destination gate sees the same values as the selected route, including calls such as RANDOM.
    const gatedRoute = ({ l, t }: { l: Link; t: Card }, index: number): Out[] => {
      const ref = { card: card.id, link: refOf(l) };
      const bindings: Record<string, string> = {};
      const declarations: Out[] = (t.inputs ?? []).map((input) => {
        const temp = `__visink_gate_${card.id}_${l.port ?? "default"}_${index}_${input.name}`;
        bindings[input.name] = temp;
        return { text: `    ~ temp ${temp} = ${inputValue(input, l.args, card, l.input)}`, ...ref };
      });
      if (implicitInputs.get(t.id)) {
        const temp = `__visink_gate_${card.id}_${l.port ?? "default"}_${index}_input`;
        bindings.input = temp;
        declarations.push({ text: `    ~ temp ${temp} = ${compileCardLogic(project, l.input?.trim() || undefined, card) ?? defaultInput}`, ...ref });
      }
      return [
        { text: `{ ${linkCond(l) || "true"}:`, ...ref },
        ...declarations,
        { text: `    { ${bindGate(t, gateOf(t), bindings)}:`, card: t.id },
        ...linkActions(l, card).map((line) => typeof line === "string" ? `    ${line}` : { ...line, text: `    ${line.text}` }),
        `        ${divert(t.id, card, l, bindings)}`,
        "    }",
        "}",
      ];
    };
    if (players.length) {
      const ordinary = pairs.filter(({ routes }) => !routes);
      if (ordinary.some((pair) => !condOf(pair))) {
        diag("error", "mixed-links", "При вариантах игрока обычная карточка должна иметь условие на входном пине", card.id);
      }
      const routes = ordinary.flatMap(({ l, t }, index): Out[] => {
        if (localGate(t)) return gatedRoute({ l, t }, index);
        const cond = condOf({ l, t });
        if (!cond) return [];
        const ref = { card: linkCond(l) && !gateOf(t) ? card.id : t.id, ...(linkCond(l) ? { link: refOf(l) } : {}) };
        const acts = linkActions(l, card);
        return acts.length
          ? [{ text: `{ ${cond}:`, ...ref }, ...acts, `    ${divert(t.id, card, l)}`, "}"]
          : [{ text: `{${cond}: ${divert(t.id, card, l)}}`, ...ref }];
      });
      const ordered = [...players.filter(({ route }) => route.option.repeat !== "fallback"), ...players.filter(({ route }) => route.option.repeat === "fallback")];
      const preview: Out[] = [];
      const rendered = ordered.flatMap(({ l, t, route }, optionIndex): Out[] => {
        const option = route.option;
        const direct = option.id === t.id && route.canvas === source;
        const optionArgs = direct ? l.args : route.args;
        const optionLink = direct ? l : route.inputLink;
        const optionSource = direct ? card : route.inputSource ?? card;
        const bindings: Record<string, string> = {};
        const optionInput = route.canvas === source ? implicitInputs.get(option.id) : usesImplicitInput(route.canvas, option);
        for (const input of option.inputs ?? []) {
          const temp = `__visink_preview_${card.id}_${l.port ?? "default"}_${optionIndex}_${input.name}`;
          preview.push({ text: `~ temp ${temp} = ${inputValue(input, optionArgs, card, optionLink?.input)}`, card: card.id, link: refOf(l) });
          bindings[input.name] = temp;
        }
        if (optionInput) {
          const temp = `__visink_preview_${card.id}_${l.port ?? "default"}_${optionIndex}_input`;
          const value = compileCardLogic(project, optionLink?.input?.trim() || undefined, optionSource) ?? defaultInput;
          preview.push({ text: `~ temp ${temp} = ${value}`, card: card.id, link: refOf(optionLink ?? l) });
          bindings.input = temp;
        }
        const lc = linkCond(l);
        const optionGate = bindGate(option, route.optionGate, bindings);
        const conditions = [lc, ...route.gates, optionGate].filter(Boolean);
        const conds = conditions.map((c) => `{${c}} `).join("");
        const ref = { canvas: lc ? source.id : route.canvas.id, card: lc ? card.id : option.id, ...(lc ? { link: refOf(l) } : {}) };
        const choiceId = choiceTextKey(`${route.canvas.legacyId ?? route.canvas.id}.${option.id}`);
        const choiceText = `${storyText(option.menuText || option.text || "…", option, bindings)} # id: ${choiceId}`;
        const head = option.repeat === "fallback" ? `* ${conds}->` : `${option.repeat === "sticky" ? "+" : "*"} ${conds}[${choiceText}]`;
        const acts = [
          ...linkActions(l, card),
          ...route.actions.flatMap((item) => actionLines(item.action).map((text) => ({ text: `    ${text}`, canvas: item.canvas, card: item.card, ...(item.link ? { link: item.link } : {}) }))),
        ];
        const optionName = option.inputs?.length || optionInput ? inputStitchName(option) : stitchName(option);
        const path = `${route.canvas === source ? optionName : `${runtimeCanvasId(project, route.canvas)}.${optionName}`}${inputCall(option, optionLink, bindings, optionSource, optionInput)}`;
        const target = `-> ${path}`;
        if (!acts.length) return [{ text: option.repeat === "fallback" ? `${head} ${path}` : `${head} ${target}`, ...ref }];
        return [{ text: head, ...ref }, ...acts, { text: `    ${target}`, card: option.id }];
      });
      return [...routes, ...preview, ...rendered, "* -> DONE"];
    }
    if (!condOf(pairs[0])) {
      if (pairs.length > 1) diag("warning", "unreachable-branch", "Несколько стрелок без условия: сработает только первая", card.id);
      const { l, t } = pairs[0];
      return [...actionLines(l.action).map((text) => ({ text, card: card.id, link: refOf(l) })), divert(t.id, card, l)];
    }
    if (pairs.some(({ t }) => localGate(t))) {
      const out: Out[] = [];
      for (const [index, pair] of pairs.entries()) {
        const { l, t } = pair;
        if (localGate(t)) {
          out.push(...gatedRoute(pair, index));
          continue;
        }
        const cond = condOf(pair);
        const acts = linkActions(l, card);
        if (!cond) return [...out, ...acts, divert(t.id, card, l)];
        out.push({ text: `{ ${cond}:`, card: card.id, link: refOf(l) }, ...acts, `    ${divert(t.id, card, l)}`, "}");
      }
      return [...out, "-> DONE"];
    }
    const out: Out[] = ["{"];
    let hasElse = false;
    for (const pair of pairs) {
      if (hasElse) {
        diag("warning", "unreachable-branch", "Несколько стрелок без условия: сработает только первая", card.id);
        break;
      }
      const { l, t } = pair;
      const cond = condOf(pair);
      const label = cond ? `- ${cond}:` : "- else:";
      const ref = { card: linkCond(l) && !gateOf(t) ? card.id : t.id, ...(linkCond(l) ? { link: refOf(l) } : {}) };
      const acts = linkActions(l, card);
      if (acts.length) out.push({ text: label, ...ref }, ...acts, `    ${divert(t.id, card, l)}`);
      else out.push({ text: `${label} ${divert(t.id, card, l)}`, ...ref });
      if (!cond) hasElse = true;
    }
    if (!hasElse) out.push("- else: -> DONE");
    out.push("}");
    return out;
  };

  const lineText = (card: Card): string | null => {
    const text = storyText(card.text ?? "", card);
    if (!text) {
      if (!isPlayerCard(project, card)) diag("warning", "empty-line", "Пустая реплика", card.id);
      return null;
    }
    const speaker = project.entities.find((e) => e.id === card.speaker);
    const prefix = speaker?.inkName ? `${speaker.inkName}: ` : "";
    const tags = [`id: ${source.legacyId ?? source.id}.${card.id}`];
    if (speaker) tags.push(`speaker: ${speaker.id}`);
    if (card.emotion) tags.push(`emotion: ${escapeTagValue(card.emotion)}`);
    if (card.stageDirection) tags.push(`dir: ${escapeTagValue(card.stageDirection)}`);
    for (const k of Object.keys(card.tags ?? {}).sort()) {
      tags.push(`${escapeTagValue(k)}: ${escapeTagValue(card.tags![k])}`);
    }
    return `${prefix}${text} # ${tags.join(" # ")}`;
  };

  const rawInk = (card: Card): string => {
    const text = card.text ?? "";
    if (!canvas.legacyId) return text;
    const legacyLocations = canvasLocations(project).filter((x) => x.canvas.legacyId);
    const targets = new Map<string, string>();
    for (const location of legacyLocations) {
      const legacyId = location.canvas.legacyId!;
      const actualId = runtimeCanvasId(project, location.canvas);
      for (const target of location.canvas.cards) {
        const actual = `${actualId}.${stitchName(target)}`;
        targets.set(`${legacyId}.${target.id}`, actual);
        if (target.entry) targets.set(`${legacyId}.${target.entry}`, `${actualId}.entry_${target.entry}`);
        if (legacyId === canvas.legacyId) {
          const local = location.canvas === source;
          targets.set(target.id, local ? stitchName(target) : actual);
          if (target.entry) targets.set(target.entry, local ? `entry_${target.entry}` : `${actualId}.entry_${target.entry}`);
        }
      }
    }
    const rewrite = (part: string) => {
      const comment = part.indexOf("//");
      const code = comment < 0 ? part : part.slice(0, comment);
      const rest = comment < 0 ? "" : part.slice(comment);
      return code.replace(/(->\s*)([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)(?![\w.])/g, (match, arrow: string, name: string) => targets.has(name) ? `${arrow}${targets.get(name)}` : match) + rest;
    };
    return text.split("\n").map((line) => line.split(/("[^"]*")/).map((part, i) => i % 2 ? part : rewrite(part)).join("")).join("\n");
  };

  const body = (card: Card): Out[] => {
    switch (card.type) {
      case "line": {
        const line = lineText(card);
        return [...(line ? [line] : []), ...actionLines(card.action), ...routing(card)];
      }
      case "hub":
      case "entry":
        return [...actionLines(card.action), ...routing(card)];
      case "exit": {
        const parent = location?.parent;
        return [parent ? `-> ${runtimeCanvasId(project, parent.canvas)}.__visink_continue_${parent.card.id}` : "-> DONE"];
      }
      case "flow": {
        const inner = sourceById.get(card.id)?.flow;
        return [...actionLines(card.action), ...(inner ? [`-> ${runtimeCanvasId(project, inner)}`] : routing(card))];
      }
      case "condition": {
        const links = outgoing.get(card.id) ?? [];
        const yes = links.filter((l) => l.port === "yes");
        const no = links.filter((l) => l.port === "no");
        let cond = card.condition?.trim();
        if (!cond) {
          diag("error", "empty-condition", "У карточки-условия не задано условие", card.id);
          cond = "true";
        }
        const indent = (out: Out[]): Out[] => out.map((line) => typeof line === "string" ? `    ${line}` : { ...line, text: `    ${line.text}` });
        return [
          ...actionLines(card.action),
          `{ ${cond}:`,
          ...indent(routing(card, yes)),
          "- else:",
          ...indent(routing(card, no)),
          "}",
        ];
      }
      case "jump": {
        const target = card.target?.trim() ?? "";
        const path = target ? resolveTarget(project, target) : null;
        if (!path) {
          diag("error", "broken-jump", target ? `Цель перехода «${target}» не найдена` : "У перехода не задана цель", card.id);
        }
        return [...actionLines(card.action), path ? `-> ${path}` : "-> DONE"];
      }
      case "ink": {
        const raw = rawInk(card).replace(/\s+$/, "");
        const lines = raw ? raw.split("\n") : [];
        const links = outgoing.get(card.id) ?? [];
        return links.length ? [...lines, ...routing(card)] : lines;
      }
    }
  };

  // Порядок стежков: обход в глубину от корня и точек входа, недостижимые — в конце по id.
  const order: Card[] = [];
  const visited = new Set<string>();
  const root = rootCard(canvas);
  const entries = canvas.cards.filter((c) => c.entry).sort((a, b) => a.entry!.localeCompare(b.entry!) || a.id.localeCompare(b.id));
  const seeds = [...(root ? [root] : []), ...entries];
  const stack = [...seeds].reverse().map((c) => c.id);
  while (stack.length) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    const card = byId.get(id);
    if (!card) continue;
    visited.add(id);
    order.push(card);
    const next = (outgoing.get(id) ?? []).map((l) => l.to);
    for (let i = next.length - 1; i >= 0; i--) if (!visited.has(next[i])) stack.push(next[i]);
  }
  for (const card of [...canvas.cards].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!visited.has(card.id)) order.push(card);
  }

  const entryNames = new Set<string>();
  for (const card of entries) {
    const name = card.entry!;
    if (!isValidInkName(name)) {
      diag("error", "bad-entry-name", `Имя точки входа «${name}»: только латиница, цифры и _`, card.id);
    }
    if (entryNames.has(name)) diag("error", "duplicate-entry", `Точка входа «${name}» уже есть в файле`, card.id);
    entryNames.add(name);
  }

  const out = new Emitter();
  out.push(HEADER);
  out.push(`=== ${canvas.id} ===`);
  if (root) out.push(`-> ${stitchName(root)}`, { canvas: key, card: root.id });
  else out.push("-> DONE");
  for (const card of entries) {
    out.push(`= entry_${card.entry}`, { canvas: key, card: card.id });
    out.push(`-> ${stitchName(card)}`, { canvas: key, card: card.id });
  }
  const cardInk: Record<string, string> = {};
  for (const card of order) {
    const block: Out[] = card.inputs?.length || implicitInputs.get(card.id)
      ? [
        `= ${stitchName(card)}`,
        `-> ${inputStitchName(card)}${inputCall(card)}`,
        `= ${inputStitchName(card)}(${[...(card.inputs ?? []).map((input) => inputParamName(card, input.name)), ...(implicitInputs.get(card.id) ? [inputParamName(card, "input")] : [])].join(", ")})`,
        ...body(card),
      ]
      : [`= ${stitchName(card)}`, ...body(card)];
    const texts: string[] = [];
    for (const line of block) {
      const text = typeof line === "string" ? line : line.text;
      const ref: LineRef =
        typeof line === "string" ? { canvas: key, card: card.id } : { canvas: line.canvas ?? key, card: line.card ?? card.id, ...(line.link ? { link: line.link } : {}) };
      out.push(text, ref);
      texts.push(text);
    }
    cardInk[card.id] = texts.join("\n");
  }
  for (const card of canvas.cards.filter((c) => c.flow)) {
    const block = routing(card);
    out.push(`= __visink_continue_${card.id}`, { canvas: key, card: card.id });
    for (const line of block) {
      out.push(typeof line === "string" ? line : line.text, typeof line === "string" ? { canvas: key, card: card.id } : { canvas: line.canvas ?? key, card: line.card ?? card.id, ...(line.link ? { link: line.link } : {}) });
    }
  }
  if (isLegacyRoot(project, source)) {
    const aliases: { canvas: Canvas; card: Card }[] = [];
    const visit = (parent: Canvas) => {
      for (const owner of parent.cards) {
        if (!owner.flow || owner.flow.legacyId !== source.legacyId) continue;
        for (const card of owner.flow.cards) if (!isBoundaryCard(card)) aliases.push({ canvas: owner.flow, card });
        visit(owner.flow);
      }
    };
    visit(source);
    for (const alias of aliases) {
      out.push(`= ${stitchName(alias.card)}`, { canvas: key, card: alias.card.id });
      out.push(`-> ${runtimeCanvasId(project, alias.canvas)}.${stitchName(alias.card)}`, { canvas: key, card: alias.card.id });
    }
    for (const alias of aliases.filter(({ card }) => card.entry).sort((a, b) => a.card.entry!.localeCompare(b.card.entry!))) {
      out.push(`= entry_${alias.card.entry}`, { canvas: key, card: alias.card.id });
      out.push(`-> ${runtimeCanvasId(project, alias.canvas)}.${stitchName(alias.card)}`, { canvas: key, card: alias.card.id });
    }
    if (source.legacyId && source.legacyId !== source.id) {
      const own = source.cards.filter((card) => !isBoundaryCard(card)).map((card) => ({ canvas: source, card }));
      const compatibility = [...own, ...aliases];
      out.push(`=== ${source.legacyId} ===`);
      out.push(`-> ${runtimeCanvasId(project, source)}`, { canvas: key });
      for (const alias of compatibility) {
        out.push(`= ${stitchName(alias.card)}`, { canvas: key, card: alias.card.id });
        out.push(`-> ${runtimeCanvasId(project, alias.canvas)}.${stitchName(alias.card)}`, { canvas: key, card: alias.card.id });
      }
      for (const alias of compatibility.filter(({ card }) => card.entry).sort((a, b) => a.card.entry!.localeCompare(b.card.entry!))) {
        out.push(`= entry_${alias.card.entry}`, { canvas: key, card: alias.card.id });
        out.push(`-> ${runtimeCanvasId(project, alias.canvas)}.${stitchName(alias.card)}`, { canvas: key, card: alias.card.id });
      }
    }
  }

  return {
    key,
    file: `${source.id}.ink`,
    text: out.lines.join("\n") + "\n",
    lineMap: out.map,
    cardInk,
  };
}

function varLiteral(v: Pick<Variable, "type" | "default">): string {
  switch (v.type) {
    case "bool":
      return v.default === true || v.default === "true" ? "true" : "false";
    case "int":
      return String(Math.trunc(Number(v.default) || 0));
    case "float": {
      const n = Number(v.default) || 0;
      return Number.isInteger(n) ? n.toFixed(1) : String(n);
    }
    case "string":
      return `"${String(v.default ?? "").replace(/"/g, "'")}"`;
  }
}

export function compileGlobals(project: Project, diagnostics: Diagnostic[] = []): { text: string; lineMap: (LineRef | null)[] } {
  const out = new Emitter();
  out.push(HEADER);
  for (const scope of [...project.entities.map((e) => ({ id: e.id, name: e.technicalName ?? e.id })), ...(project.variables.sets ?? [])]) {
    const error = namespaceError(project, scope.name, scope.id);
    if (error) diagnostics.push({ severity: "error", code: "bad-namespace", message: `${scope.name}: ${error}` });
  }
  const seen = new Set<string>();
  const check = (sourceName: string, owner?: string, func?: string) => {
    const name = scopedInkName(owner, sourceName, project);
    const ref = { ...(func ? { func } : {}), ...(owner ? { funcOwner: owner } : {}) };
    if (!isValidInkName(name)) {
      diagnostics.push({ severity: "error", code: "bad-var-name", message: `Имя «${sourceName}»: только латиница, цифры и _`, ...ref });
    }
    if (seen.has(name)) diagnostics.push({ severity: "error", code: "duplicate-var", message: `Имя «${name}» объявлено дважды`, ...ref });
    seen.add(name);
  };
  for (const v of project.variables.vars) {
    check(v.name, v.owner);
    out.push(`VAR ${scopedInkName(v.owner, v.name, project)} = ${varLiteral(v)}`);
  }
  for (const l of project.variables.lists) {
    check(l.name, l.owner);
    const items = l.items.map((i) => (l.initial.includes(i) ? `(${i})` : i));
    out.push(`LIST ${scopedInkName(l.owner, l.name, project)} = ${items.join(", ")}`);
  }
  const functions = project.variables.functions ?? [];
  for (const f of functions) {
    check(f.name, f.owner, f.name);
    for (const p of f.params) {
      if (!isValidInkName(p)) diagnostics.push({ severity: "error", code: "bad-param", message: `Параметр «${p}»: только латиница, цифры и _`, func: f.name, funcOwner: f.owner });
    }
  }
  for (const f of functions.filter((x) => x.external)) out.push(`EXTERNAL ${scopedInkName(f.owner, f.name, project)}(${f.params.join(", ")})`, { func: f.name, funcOwner: f.owner });
  for (const f of functions) {
    const ref = { func: f.name, funcOwner: f.owner };
    out.push("");
    out.push(`=== function ${scopedInkName(f.owner, f.name, project)}(${f.params.join(", ")}) ===`, ref);
    const body = compileLogic(project, f.body.replace(/\s+$/, ""), f.owner, f.params);
    for (const line of body ? body.split("\n") : ["~ return"]) out.push(line, ref);
  }
  return { text: out.lines.join("\n") + "\n", lineMap: out.map };
}

export function buildProject(project: Project): BuildResult {
  project = prepareProject(structuredClone(project));
  const diagnostics: Diagnostic[] = [];
  const files = new Map<string, string>();
  const lineMaps = new Map<string, (LineRef | null)[]>();
  const canvases: Record<string, CompiledCanvas> = {};

  const locations = canvasLocations(project).sort((a, b) => a.canvas.id.localeCompare(b.canvas.id));
  const ids = new Set<string>();
  for (const { canvas } of locations) {
    const key = canvas.id;
    const lowerId = canvas.id.toLowerCase();
    if (!isValidInkName(canvas.id) || lowerId === "globals" || canvas.id !== "main" && lowerId === "main") {
      diagnostics.push({ severity: "error", code: "bad-canvas-id", canvas: key, message: `Имя файла «${canvas.id}»: недопустимо или зарезервировано (main, globals)` });
    }
    if (ids.has(lowerId)) diagnostics.push({ severity: "error", code: "duplicate-canvas", canvas: key, message: `Файл с именем «${canvas.id}» уже есть или совпадает по регистру` });
    ids.add(lowerId);
    if (canvas.cards.filter((c) => c.type === "entry").length !== 1 || canvas.cards.filter((c) => c.type === "exit").length !== 1) {
      diagnostics.push({ severity: "error", code: "canvas-boundaries", canvas: key, message: "На холсте должны быть ровно один «Вход» и один «Выход»" });
    }
    const compiled = compileCanvas(project, key, canvas, diagnostics);
    canvases[key] = compiled;
    if (canvas.id !== "main") {
      files.set(compiled.file, compiled.text);
      lineMaps.set(compiled.file, compiled.lineMap);
    }
    if (isLegacyRoot(project, canvas)) {
      const family = flowCards(canvas).filter(({ canvas: owner, card }) => owner.legacyId === canvas.legacyId && !isBoundaryCard(card));
      const seenCards = new Set<string>();
      const seenEntries = new Set<string>();
      for (const { card } of family) {
        if (seenCards.has(card.id)) diagnostics.push({ severity: "error", code: "duplicate-card", canvas: key, card: card.id, message: `Id карточки «${card.id}» повторяется в прежнем адресном пространстве` });
        seenCards.add(card.id);
        if (card.entry && seenEntries.has(card.entry)) diagnostics.push({ severity: "error", code: "duplicate-entry", canvas: key, card: card.id, message: `Точка входа «${card.entry}» уже есть в файле` });
        if (card.entry) seenEntries.add(card.entry);
      }
    }
  }

  const globals = compileGlobals(project, diagnostics);
  files.set("globals.ink", globals.text);
  lineMaps.set("globals.ink", globals.lineMap);

  let start: string | null = null;
  if (project.settings.start) {
    start = resolveTarget(project, project.settings.start);
    if (!start) {
      diagnostics.push({ severity: "error", code: "bad-start", message: `Стартовая точка «${project.settings.start}» не найдена` });
    }
  }
  const mainBody = canvases.main.text.slice(HEADER.length + 1);
  const main = [HEADER, "INCLUDE globals.ink", ...locations.filter(({ canvas }) => canvas.id !== "main").map(({ canvas }) => `INCLUDE ${canvas.id}.ink`), "", `-> ${runtimeCanvasId(project, project.canvases.main)}`, mainBody];
  files.set("main.ink", main.join("\n"));
  lineMaps.set("main.ink", [...Array(locations.length - 1 + 4).fill(null), ...canvases.main.lineMap.slice(1)]);

  const manifest: Manifest = {
    version: 1,
    start,
    canvases: locations.map(({ canvas: c }) => ({
      id: c.id,
      title: c.title,
      file: `${c.id}.ink`,
      entries: c.cards
        .filter((card) => card.entry)
        .map((card) => ({ name: card.entry!, path: resolveTarget(project, `${c.legacyId ?? c.id}.${card.entry}`)! }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    })),
    externals: (project.variables.functions ?? [])
      .filter((f) => f.external)
      .map((f) => ({ name: scopedInkName(f.owner, f.name, project), params: f.params, ...(f.description ? { description: f.description } : {}), ...(f.owner ? { owner: f.owner, sourceName: f.name } : {}) })),
    characters: project.entities

      .map((e) => ({ id: e.id, name: e.name, inkName: e.inkName, color: e.color, portrait: e.portrait, isPlayer: e.isPlayer })),
    lines: {},
    choices: {},
  };
  for (const { canvas: c } of locations) {
    for (const card of c.cards) {
      if (card.type !== "line") continue;
      const address = c.legacyId ?? c.id;
      const lineId = `${address}.${card.id}`;
      if (card.text?.trim()) manifest.lines[lineId] = { canvas: address, card: card.id, speaker: card.speaker, text: card.text, emotion: card.emotion };
      if (isPlayerCard(project, card)) manifest.choices[choiceTextKey(lineId)] = { line: lineId, canvas: address, card: card.id, text: card.menuText || card.text || "…" };
    }
  }
  files.set("manifest.json", stableStringify(manifest));

  const catalog = localizationCatalog(project);
  const sourceLocale = project.localization?.sourceLocale ?? project.settings.languages[0] ?? "ru";
  const localeIds = new Set([...project.settings.languages.filter((locale) => locale !== sourceLocale), ...Object.keys(project.localization?.translations ?? {})]);
  const translations = Object.fromEntries([...localeIds].sort().map((locale) => [locale, Object.fromEntries(catalog.flatMap((entry) => {
    const value = project.localization?.translations[locale]?.[entry.key];
    return value ? [[entry.key, value]] : [];
  }))]));
  files.set("localization.export.json", stableStringify({
    version: 1,
    sourceLocale,
    catalog: Object.fromEntries(catalog.map(({ key, ...entry }) => [key, entry])),
    translations,
  }));

  return { files, lineMaps, canvases, diagnostics, manifest };
}

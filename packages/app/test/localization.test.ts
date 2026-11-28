import { describe, expect, it } from "vitest";
import { Story } from "inkjs/full";
import { addCanvas, addCard, renameNestedCanvas, renameVariable } from "../src/ops";
import { moveCards } from "../src/organization";
import { moveVariable } from "../src/namespaceOps";
import { canvasAtPath, choiceTextKey, createCard, createProject, loadProject, localizationCatalog, MemoryFs, saveProject, writeBuild } from "@visink/core";
import { buildProject } from "@visink/compiler";
import { checkProject } from "@visink/checker";

describe("локализация", () => {
  it("связывает стабильные ключи с runtime-тегами и не перезаписывает исходник при пустом buildDir", async () => {
    const p = createProject("Локализация");
    const option = createCard("option", "line", { speaker: "ent_player", text: "Выбрано", menuText: "Выбор" });
    p.canvases.main.cards.push(option);
    p.canvases.main.links = [
      { from: "__entry", to: option.id, order: 0, kind: "divert" },
      { from: option.id, to: "__exit", order: 0, kind: "divert" },
    ];
    const lineId = "main.option";
    const choiceId = choiceTextKey(lineId);
    p.localization!.translations.en = {
      [lineId]: { text: "Chosen", status: "ready", comment: "body" },
      [choiceId]: { text: "Choose", status: "draft" },
    };
    const result = checkProject(p);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.build.manifest.lines[lineId]?.text).toBe("Выбрано");
    expect(result.build.manifest.choices[choiceId]).toMatchObject({ line: lineId, text: "Выбор" });
    const story = new Story(result.storyJson!);
    story.ContinueMaximally();
    expect(story.currentChoices[0].tags).toEqual([`id: ${choiceId}`]);
    const exported = JSON.parse(result.build.files.get("localization.export.json")!);
    expect(exported.sourceLocale).toBe("ru");
    expect(exported.catalog[choiceId]).toMatchObject({ kind: "choice", lineId, source: "Выбор" });
    expect(exported.translations.en[choiceId]).toEqual({ text: "Choose", status: "draft" });

    const fs = new MemoryFs();
    await saveProject(fs, p);
    const source = await fs.readText("localization.json");
    await writeBuild(fs, "", result.build.files);
    expect(await fs.readText("localization.json")).toBe(source);
    expect(await fs.readText("localization.export.json")).toBe(result.build.files.get("localization.export.json"));
    expect((await loadProject(fs)).localization).toEqual(p.localization);
  });

  it("переносит переводы при rename/move и не затрагивает совпадающие namespace", () => {
    const p = createProject("Ключи");
    const root = p.canvases.main;
    const sourcePath = [addCanvas(p, "Source")];
    const targetPath = [addCanvas(p, "Target")];
    const source = canvasAtPath(root, sourcePath)!;
    const line = addCard(source, "line", { x: 0, y: 0 }, { text: "Исходная реплика" }, root);
    const initialKey = localizationCatalog(p).find((row) => row.source === line.text)!.key;
    p.localization!.translations.en = {
      [initialKey]: { text: "Original line", status: "ready", comment: "QA" },
      [`${initialKey}.stageDirection`]: { text: "Empty original survives", status: "draft" },
    };
    renameNestedCanvas(p, sourcePath, "renamed");
    const renamedKey = localizationCatalog(p).find((row) => row.source === line.text)!.key;
    expect(p.localization!.translations.en[renamedKey]?.text).toBe("Original line");
    moveCards(p, "main", sourcePath, [line.id], "main", targetPath);
    const movedKey = localizationCatalog(p).find((row) => row.source === line.text)!.key;
    expect(p.localization!.translations.en[movedKey]).toMatchObject({ text: "Original line", status: "ready", comment: "QA" });
    expect(p.localization!.translations.en[`${movedKey}.stageDirection`]?.text).toBe("Empty original survives");

    p.variables.vars.push({ name: "old", type: "bool", default: false, description: "Описание" });
    p.variables.sets = [{ id: "set", name: "set" }];
    p.localization!.translations.en["variable.global.old.description"] = { text: "Description", status: "ready" };
    renameVariable(p, "old", "new");
    moveVariable(p, "new", undefined, "set");
    expect(p.localization!.translations.en["variable.set.new.description"]?.text).toBe("Description");

    const collision = createProject("Разные namespace");
    const nestedPath = [addCanvas(collision, "Entity")];
    expect(canvasAtPath(collision.canvases.main, nestedPath)!.id).toBe("entity");
    collision.localization!.translations.en = { "entity.ent_player.name": { text: "Player", status: "ready" } };
    renameNestedCanvas(collision, nestedPath, "Renamed");
    expect(collision.localization!.translations.en["entity.ent_player.name"]?.text).toBe("Player");
  });

  it("не дублирует заголовок вложенности и отдельно хранит menuText", () => {
    const p = createProject("Каталог");
    const flow = createCard("box", "flow", { text: "Один заголовок", description: "Описание" });
    flow.flow!.cards.push(createCard("inside", "line", { speaker: "ent_player", text: "Тело", menuText: "Кнопка" }));
    p.canvases.main.cards.push(flow);
    const rows = localizationCatalog(p);
    expect(rows.filter((row) => row.source === "Один заголовок")).toHaveLength(1);
    expect(rows.find((row) => row.kind === "choice")?.key).toBe("flow_box.inside.menuText");
    expect(rows.find((row) => row.kind === "line" && row.source === "Тело")?.key).toBe("flow_box.inside");
  });
});

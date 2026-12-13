import { describe, expect, it } from "vitest";
import {
  buildSnippetAroundQuery,
  collectChatMatches,
  findHitIndexForEventId,
  findTextRanges,
  splitTextWithHighlights,
} from "./chatFind";
import type { ChatItem } from "./chat";

describe("findTextRanges", () => {
  it("encuentra coincidencias sin distinguir mayúsculas ni tildes", () => {
    const text = "mirá la zona horária y la Zona Horaria de Asunción";
    const ranges = findTextRanges(text, "zona horaria");
    expect(ranges).toHaveLength(2);
    expect(text.slice(ranges[0][0], ranges[0][1])).toBe("zona horária");
    expect(text.slice(ranges[1][0], ranges[1][1])).toBe("Zona Horaria");
  });

  it("maneja caracteres NFD descompuestos sin correr índices", () => {
    const text = "la zona hora\u0301ria actual";
    const ranges = findTextRanges(text, "zona horaria");
    expect(ranges).toHaveLength(1);
    expect(text.slice(ranges[0][0], ranges[0][1])).toBe("zona hora\u0301ria");
  });

  it("devuelve vacío si la consulta está vacía o solo espacios", () => {
    expect(findTextRanges("hola mundo", "")).toEqual([]);
    expect(findTextRanges("hola mundo", "   ")).toEqual([]);
  });
});

describe("collectChatMatches", () => {
  const items: ChatItem[] = [
    { kind: "user", key: "u-1", text: "mirá la zona horária del cron", eventIds: [0] },
    { kind: "tool", key: "t-1", id: "t1", title: "Leyó zona_horaria.ts", status: "completed", eventIds: [1] },
    { kind: "agent", key: "a-2", text: "Revisé la Zona Horaria del servidor.", streaming: false, eventIds: [2, 3] },
  ];

  it("reúne todas las coincidencias con who='any' y asigna índices y posición en el riel", () => {
    const { occurrences, byItemKey } = collectChatMatches(items, "zona horaria", "any");
    expect(occurrences).toHaveLength(2);
    expect(occurrences[0]).toMatchObject({ itemKey: "u-1", hitIndex: 0 });
    expect(occurrences[1]).toMatchObject({ itemKey: "a-2", hitIndex: 1 });
    expect(occurrences[0].railPct).toBeLessThan(occurrences[1].railPct);
    expect(byItemKey.get("u-1")).toHaveLength(1);
    expect(byItemKey.get("a-2")).toHaveLength(1);
  });

  it("filtra por autor: user, agent, tool", () => {
    expect(collectChatMatches(items, "zona horaria", "user").occurrences).toHaveLength(1);
    expect(collectChatMatches(items, "zona horaria", "agent").occurrences).toHaveLength(1);
    expect(collectChatMatches(items, "zona horaria", "tool").occurrences).toHaveLength(0);
    expect(collectChatMatches(items, "zona_horaria", "tool").occurrences).toHaveLength(1);
  });

  it("ubica el hitIndex correspondiente a un eventId dado", () => {
    const { occurrences } = collectChatMatches(items, "zona horaria", "any");
    expect(findHitIndexForEventId(items, occurrences, 0)).toBe(0);
    expect(findHitIndexForEventId(items, occurrences, 2)).toBe(1);
    expect(findHitIndexForEventId(items, occurrences, 3)).toBe(1);
    expect(findHitIndexForEventId(items, occurrences, 99)).toBe(0);
  });

  it("encuentra coincidencias en 2000 mensajes manteniendo orden e hitIndex secuencial", () => {
    const bulk: ChatItem[] = Array.from({ length: 2000 }, (_, i) =>
      i % 2 === 0
        ? {
            kind: "user",
            key: `u-${i}`,
            text: i === 0 || i === 1998 ? `mensaje ${i} con marca unica` : `mensaje ${i} comun`,
            eventIds: [i],
          }
        : {
            kind: "agent",
            key: `a-${i}`,
            text: i === 1001 ? `respuesta ${i} con Marca Única` : `respuesta ${i}`,
            streaming: false,
            eventIds: [i],
          },
    );

    const { occurrences, byItemKey } = collectChatMatches(bulk, "marca unica", "any");
    expect(occurrences).toHaveLength(3);
    expect(occurrences.map((o) => [o.itemKey, o.hitIndex])).toEqual([
      ["u-0", 0],
      ["a-1001", 1],
      ["u-1998", 2],
    ]);
    expect(occurrences[0].railPct).toBe(2);
    expect(occurrences[1].railPct).toBeGreaterThan(occurrences[0].railPct);
    expect(occurrences[2].railPct).toBe(98);
    expect(byItemKey.get("u-0")).toHaveLength(1);
    expect(byItemKey.get("a-1001")).toHaveLength(1);
  });
});

describe("splitTextWithHighlights", () => {
  it("divide el texto en segmentos normales y marcados con isCurrent", () => {
    const parts = splitTextWithHighlights(
      "Hola zona horária y Zona Horaria!",
      [
        { start: 5, end: 17, hitIndex: 0 },
        { start: 20, end: 32, hitIndex: 1 },
      ],
      1,
    );
    expect(parts).toEqual([
      { text: "Hola ", hitIndex: null, isCurrent: false },
      { text: "zona horária", hitIndex: 0, isCurrent: false },
      { text: " y ", hitIndex: null, isCurrent: false },
      { text: "Zona Horaria", hitIndex: 1, isCurrent: true },
      { text: "!", hitIndex: null, isCurrent: false },
    ]);
  });
});

describe("buildSnippetAroundQuery", () => {
  it("recorta textos largos alrededor de la coincidencia preservando mayúsculas y tildes", () => {
    const prefix = "a".repeat(80);
    const suffix = "b".repeat(80);
    const full = `${prefix} Zona Horaria de Asunción ${suffix}`;
    const snippet = buildSnippetAroundQuery(full, "zona horar");
    expect(snippet).toContain("Zona Horaria de Asunción");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet.length).toBeLessThan(full.length);
  });

  it("devuelve el texto completo si ya es corto", () => {
    const full = "acordate de la Zona Horaria de Asunción";
    expect(buildSnippetAroundQuery(full, "zona horar")).toBe(full);
  });

  it("ancla el recorte al primer término cuando AND + prefijo no son contiguos", () => {
    const pad = "x".repeat(90);
    const full = `${pad} despliegue en ambiente ${pad} hacia produccion ${pad}`;
    const snippet = buildSnippetAroundQuery(full, "despliegue prod");
    expect(snippet).toContain("despliegue en ambiente");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
  });
});

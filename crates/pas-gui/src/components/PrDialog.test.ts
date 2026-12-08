import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { PrDialogContent } from "./PrDialog";

describe("PrDialog", () => {
  it("deshabilita subir cuando un commit viola una regla", () => {
    const html = renderToStaticMarkup(createElement(PrDialogContent, {draft:{base:"main",title:"cambio",commits:[{id:"abc",message:"cambio"}],violations:[{commit:"abc",rule:"prohibido",text:"Corregilo antes de subir."}]}, onClose:() => {}, onCreate:async () => {}}));
    expect(html).toContain("Corregilo antes de subir.");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[^<]*Subir y abrir PR/);
  });
});

import { expect, it } from "vitest";
import { requestDescription } from "./prDescription";

it("junta la respuesta del agente para el campo sin crear el PR", async () => {
  let deliver: ((event: { type: string; text?: string }) => void) | undefined;
  const prompts: string[] = [];
  const result = requestDescription(async callback => { deliver = callback; return () => {}; }, async text => { prompts.push(text); deliver?.({type:"agent_chunk", text:"Qué cambia\n"}); deliver?.({type:"agent_chunk", text:"Un cambio."}); deliver?.({type:"agent_message_end"}); }, 1000);
  expect(await result).toBe("Qué cambia\nUn cambio.");
  expect(prompts).toEqual(["Escribí la descripción del PR para estos commits, en el idioma del repo, con las secciones Qué cambia y Cómo probar. Respondé solo con el texto."]);
});

const prompt = "Escribí la descripción del PR para estos commits, en el idioma del repo, con las secciones Qué cambia y Cómo probar. Respondé solo con el texto.";
type AgentEvent = { type: string; text?: string; message?: string };
export async function requestDescription(subscribe: (callback: (event: AgentEvent) => void) => Promise<() => void>, send: (text: string) => Promise<void>, timeoutMs = 120_000): Promise<string> {
  let resolve!: (value: string) => void;
  let reject!: (error: unknown) => void;
  const result = new Promise<string>((ok, fail) => { resolve = ok; reject = fail; });
  let text = "";
  const unsubscribe = await subscribe(event => {
    if (event.type === "agent_chunk") text += event.text ?? "";
    else if (event.type === "agent_message_end") resolve(text);
    else if (event.type === "error") reject(new Error(event.message ?? "El agente no pudo responder. Volvé a intentar."));
  });
  const timer = setTimeout(() => reject(new Error("El agente no respondió. Revisá la sesión y volvé a intentar.")), timeoutMs);
  try { await send(prompt); return await result; }
  finally { clearTimeout(timer); unsubscribe(); }
}

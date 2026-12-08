import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { AgentLogo } from "./AgentLogo";

describe("AgentLogo", () => {
  it("renders Claude SVG asterisk in #D97757 at requested size", () => {
    const html = renderToStaticMarkup(createElement(AgentLogo, { agent: "claude", size: 20 }));
    expect(html).toContain("<svg");
    expect(html).toContain("#D97757");
    expect(html).toContain('width="20"');
    expect(html).toContain('height="20"');
  });

  it("renders Codex OpenAI SVG in white at requested size", () => {
    const html = renderToStaticMarkup(createElement(AgentLogo, { agent: "codex", size: 18 }));
    expect(html).toContain("<svg");
    expect(html).toMatch(/#ffffff|currentColor/i);
    expect(html).toContain('width="18"');
    expect(html).toContain('height="18"');
  });

  it("renders Antigravity PNG at requested size", () => {
    const html = renderToStaticMarkup(createElement(AgentLogo, { agent: "antigravity", size: 24 }));
    expect(html).toContain("<img");
    expect(html).toContain('width="24"');
    expect(html).toContain('height="24"');
  });

  it("renders Phosphor TerminalWindow SVG for generic command sessions", () => {
    const html = renderToStaticMarkup(createElement(AgentLogo, { agent: "command", size: 16 }));
    expect(html).toContain("<svg");
    expect(html).toContain('width="16"');
    expect(html).toContain('height="16"');
  });
});

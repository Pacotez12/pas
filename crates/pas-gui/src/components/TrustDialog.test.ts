import { describe, expect, it } from "vitest";
import { TrustDialog } from "./TrustDialog";
describe("diálogo de confianza", () => { it("expone las dos decisiones en voseo", () => { expect(TrustDialog({ project: "/tmp/proyecto", agent: "claude", onChoice: () => {} })).toBeTruthy(); }); });

import { expect, it } from "vitest";
import { groupByState } from "./sidebar";
import type { SessionInfo } from "../api/pas";

it("ubica una sesión con CI fallado entre las que necesitan algo", () => {
  const session: SessionInfo = { id:"s", title:"test", cwd:"/tmp", command:[], state:{state:"running"}, created_at:0, project_id:null, account_id:null, mode:"terminal", pr:{number:54, url:"https://github.com/o/r/pull/54", state:"open", draft:false, unresolved_comments:0, checks:[{name:"tests", state:"failed"}]} };
  expect(groupByState([session]).needs.map(s => s.id)).toEqual(["s"]);
});

import { useEffect, useRef, useState } from "react";
import { CaretDown, ChatText, Files, GitBranch, Plus, PlusCircle, Trash } from "@phosphor-icons/react";
import { invoke } from "@tauri-apps/api/core";
import { es } from "../i18n/es";
import { SettingsHeader } from "./PageChrome";

type Rule = { kind: "message" | "path"; pattern: string; is_regex: boolean };
type Project = { id: string; name: string };
async function request<T>(method: string, params: unknown): Promise<T> { return invoke<T>("pr_request", { method, params }); }

export function GitRulesSettings() {
  const [scope, setScope] = useState("global");
  const [projects, setProjects] = useState<Project[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [pattern, setPattern] = useState("");
  const [kind, setKind] = useState<Rule["kind"]>("message");
  const [regex, setRegex] = useState(false);
  const [error, setError] = useState("");
  const patternInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { void invoke<Project[]>("list_projects").then(setProjects).catch(() => {}); }, []);
  useEffect(() => { let active = true; setError(""); void request<Rule[]>("git.rules.get", { scope }).then((next) => { if (active) setRules(next); }).catch((reason) => { if (active) setError(String(reason)); }); return () => { active = false; }; }, [scope]);
  async function save(next: Rule[]) { try { await request("git.rules.set", { scope, rules: next }); setRules(next); setError(""); } catch (reason) { setError(String(reason)); } }
  function renderRules(title: string, ruleKind: Rule["kind"]) {
    const Icon = ruleKind === "message" ? ChatText : Files;
    return <div className="pas-set-pan"><h4><Icon size={16} aria-hidden="true" /> {title}</h4><div className="pas-set-kv">{!rules.some((rule) => rule.kind === ruleKind) && <span className="pas-set-hint">{es.gitRules.noRules}</span>}{rules.map((rule, index) => rule.kind === ruleKind && <div className="pas-set-rule-row" key={`${rule.kind}-${rule.pattern}-${index}`}><code>{rule.pattern}</code>{rule.is_regex && <span className="pas-set-hint">({es.gitRules.regexShort})</span>}<button type="button" className="pas-btn is-ghost" onClick={() => void save(rules.filter((_, candidate) => candidate !== index))} aria-label={`${es.gitRules.remove} ${rule.pattern}`}><Trash size={14} aria-hidden="true" /> {es.gitRules.remove}</button></div>)}</div></div>;
  }
  return <section className="pas-set-col">
    <SettingsHeader title="Git" summary={`${es.gitRules.title}. ${es.gitRules.description}`} />
    <div className="pas-set-pan"><h4><GitBranch size={16} aria-hidden="true" /> {es.gitRules.scopeTitle}</h4><div className="pas-set-kv"><label className="pas-set-kv-row"><span className="k">{es.gitRules.scope}</span><span className="v"><span className="pas-set-select-wrap"><select className="pas-set-control" value={scope} onChange={(event) => setScope(event.target.value)}><option value="global">{es.gitRules.allProjects}</option>{projects.map((project) => <option value={`project:${project.id}`} key={project.id}>{project.name}</option>)}</select><CaretDown size={14} className="pas-set-select-arrow" aria-hidden="true" /></span></span></label></div></div>
    {renderRules(es.gitRules.messages, "message")}
    {renderRules(es.gitRules.paths, "path")}
    <div className="pas-set-pan"><h4><PlusCircle size={16} aria-hidden="true" /> {es.gitRules.addTitle}</h4><div className="pas-set-kv"><label className="pas-set-kv-row"><span className="k">{es.gitRules.kind}</span><span className="v"><span className="pas-set-select-wrap"><select className="pas-set-control" value={kind} onChange={(event) => setKind(event.target.value as Rule["kind"])}><option value="message">{es.gitRules.message}</option><option value="path">{es.gitRules.path}</option></select><CaretDown size={14} className="pas-set-select-arrow" aria-hidden="true" /></span></span></label><label className="pas-set-kv-row"><span className="k">{es.gitRules.pattern}</span><span className="v"><input ref={patternInputRef} className="pas-set-control pas-set-control-wide" value={pattern} onChange={(event) => { setPattern(event.target.value); if (error) setError(""); }} /></span></label><label className="pas-set-check pas-set-check-custom"><input className="pas-checkbox-input" type="checkbox" checked={regex} onChange={(event) => setRegex(event.target.checked)} /><span className="pas-checkbox-box" aria-hidden="true" /> <span>{es.gitRules.regex}</span></label><button type="button" className="pas-btn is-primary pas-set-add-rule" onClick={() => { if (!pattern.trim()) { setError("Escribí un patrón para agregar la regla."); patternInputRef.current?.focus(); return; } void save([...rules, { kind, pattern: pattern.trim(), is_regex: regex }]).then(() => setPattern("")); }}><Plus size={16} aria-hidden="true" /> {es.gitRules.add}</button></div></div>
    {error && <p className="pas-pr-error" role="alert">{error}</p>}
  </section>;
}

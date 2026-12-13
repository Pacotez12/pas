import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import pasMarkUrl from "../assets/pas-mark-sin-broche.svg";
import { es } from "../i18n/es";
import { SettingsHeader } from "./PageChrome";

export function AboutSettings() {
  const [version, setVersion] = useState<string>("");

  useEffect(() => {
    let active = true;
    void getVersion()
      .then((v) => {
        if (active) setVersion(v);
      })
      .catch(() => {
        // Sin runtime de Tauri en tests unitarios o navegador.
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <section className="pas-set-col" data-testid="settings-about">
      <SettingsHeader title="Acerca de pas" />
      <div className="pas-set-pan pas-about">
        <img src={pasMarkUrl} alt={es.app.name} className="pas-about-mark" />
        <p className="pas-serif pas-about-word">{es.app.name}</p>
        <p className="pas-about-full">{es.about.fullName}</p>
        {version && <div className="pas-about-ver">v{version}</div>}
        <p className="pas-about-sub">{es.about.tagline}</p>
      </div>
    </section>
  );
}

use std::net::TcpListener;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Probe {
    Free,
    SamePlace,
    Other { comm: String, pid: u32 },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PortWarning {
    pub port: u16,
    pub var_name: String,
    pub message: String,
}

pub fn probe_tcp_bind(port: u16) -> Probe {
    match TcpListener::bind(("127.0.0.1", port)) {
        Ok(listener) => {
            drop(listener);
            Probe::Free
        }
        Err(_) => Probe::Other {
            comm: "otro proceso".into(),
            pid: 0,
        },
    }
}

pub fn port_env(
    block: Option<(u16, u16)>,
    probe: &dyn Fn(u16) -> Probe,
) -> (Vec<(String, String)>, Vec<PortWarning>) {
    let Some((start, end)) = block else {
        return (Vec::new(), Vec::new());
    };

    let mut vars = Vec::new();
    let mut warnings = Vec::new();
    vars.push(("PAS_PORT_RANGE".into(), format!("{start}-{end}")));

    for (idx, port) in (start..=end).enumerate() {
        let var_name = if idx == 0 {
            "PAS_PORT".to_string()
        } else {
            format!("PAS_PORT_{}", idx + 1)
        };
        match probe(port) {
            Probe::Free | Probe::SamePlace => {
                vars.push((var_name, port.to_string()));
            }
            Probe::Other { comm, pid } => {
                warnings.push(PortWarning {
                    port,
                    var_name: var_name.clone(),
                    message: format!(
                        "El puerto {port} lo usa otro programa ({comm}, pid {pid}); no te lo pasé como {var_name}."
                    ),
                });
            }
        }
    }

    (vars, warnings)
}

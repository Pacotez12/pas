pub mod env;
pub mod listen;
pub mod watch;

use std::fmt;

use serde::{Deserialize, Serialize};

pub const MIN_PORT_BASE: u16 = 1024;
pub const MAX_PORT_BASE: u16 = 60_000;
pub const MIN_PORT_SIZE: u16 = 2;
pub const MAX_PORT_SIZE: u16 = 50;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortCfg {
    pub base: u16,
    pub size: u16,
}

impl Default for PortCfg {
    fn default() -> Self {
        Self {
            base: 8000,
            size: 10,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PortCfgError(pub String);

impl fmt::Display for PortCfgError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for PortCfgError {}

pub fn validate(cfg: PortCfg) -> Result<(), PortCfgError> {
    if cfg.base < MIN_PORT_BASE || cfg.base > MAX_PORT_BASE {
        return Err(PortCfgError(format!(
            "El primer puerto tiene que estar entre {MIN_PORT_BASE} y {MAX_PORT_BASE}."
        )));
    }
    if cfg.size < MIN_PORT_SIZE || cfg.size > MAX_PORT_SIZE {
        return Err(PortCfgError(format!(
            "Los puertos por carpeta tienen que estar entre {MIN_PORT_SIZE} y {MAX_PORT_SIZE}."
        )));
    }
    Ok(())
}

pub fn block(cfg: PortCfg, place_index: u32) -> Option<(u16, u16)> {
    let offset = (place_index as u64).checked_mul(cfg.size as u64)?;
    let start = (cfg.base as u64).checked_add(offset)?;
    let end = start.checked_add((cfg.size as u64).checked_sub(1)?)?;
    if end > u16::MAX as u64 {
        return None;
    }
    Some((start as u16, end as u16))
}

use std::collections::{HashMap, VecDeque};
use std::fs::{self, Permissions};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream as StdUnixStream;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use pas_core::CoreError;
use pas_core::protocol::{
    ERR_INVALID_PARAMS, EVENT_RESYNC, EVENT_SESSION_OUTPUT, IdParams, METHOD_SESSION_SNAPSHOT,
    METHOD_SESSION_SUBSCRIBE, METHOD_SESSION_SUBSCRIBE_ALL, METHOD_SESSION_UNSUBSCRIBE,
    Notification, Request, Response, RpcError, SessionOutputEvent,
};
use pas_core::socket::{read_msg, validate_socket_path};
use serde::Serialize;
use serde_json::json;
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::{Notify, broadcast, mpsc};
use tokio::task::JoinHandle;

use crate::manager::Manager;
use crate::rpc;

const CLIENT_OUTBOUND_QUEUE: usize = 32;
pub const SUBSCRIBER_BUFFER_CAP_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PushResult {
    pub resynced: bool,
}

#[derive(Debug)]
pub struct SubscriberQueue {
    cap_bytes: usize,
    queued_bytes: usize,
    frames: VecDeque<Vec<u8>>,
    closed: bool,
}

impl SubscriberQueue {
    pub fn new(cap_bytes: usize) -> Self {
        Self {
            cap_bytes,
            queued_bytes: 0,
            frames: VecDeque::new(),
            closed: false,
        }
    }

    pub fn push(&mut self, frame: Vec<u8>) -> PushResult {
        if self.closed {
            return PushResult { resynced: false };
        }
        if self.queued_bytes.saturating_add(frame.len()) > self.cap_bytes {
            self.frames.clear();
            self.queued_bytes = 0;
            let mut resync =
                serde_json::to_vec(&Notification::new(EVENT_RESYNC, json!({}))).unwrap_or_default();
            resync.push(b'\n');
            self.queued_bytes = resync.len();
            self.frames.push_back(resync);
            return PushResult { resynced: true };
        }
        self.queued_bytes += frame.len();
        self.frames.push_back(frame);
        PushResult { resynced: false }
    }

    pub fn drain(&mut self) -> Vec<Vec<u8>> {
        self.queued_bytes = 0;
        self.frames.drain(..).collect()
    }

    pub fn close(&mut self) {
        self.closed = true;
    }
}

#[derive(Clone)]
struct OutboundTx {
    queue: Arc<Mutex<SubscriberQueue>>,
    notify: Arc<Notify>,
}

impl OutboundTx {
    fn new() -> (Self, Arc<Mutex<SubscriberQueue>>, Arc<Notify>) {
        let queue = Arc::new(Mutex::new(SubscriberQueue::new(
            SUBSCRIBER_BUFFER_CAP_BYTES,
        )));
        let notify = Arc::new(Notify::new());
        (
            Self {
                queue: Arc::clone(&queue),
                notify: Arc::clone(&notify),
            },
            queue,
            notify,
        )
    }

    async fn send(&self, frame: Vec<u8>) -> Result<(), ()> {
        let closed = {
            let mut q = self.queue.lock().map_err(|_| ())?;
            if q.closed {
                true
            } else {
                q.push(frame);
                false
            }
        };
        if closed {
            return Err(());
        }
        self.notify.notify_one();
        Ok(())
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ServerError {
    #[error("pasd ya está corriendo en {}.", path.display())]
    AlreadyRunning { path: PathBuf },

    #[error(transparent)]
    Core(#[from] CoreError),

    #[error("{0}")]
    Io(#[from] std::io::Error),
}

pub fn bind(path: &Path) -> Result<UnixListener, ServerError> {
    validate_socket_path(path)?;
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
        && !parent.exists()
    {
        fs::create_dir_all(parent)?;
        fs::set_permissions(parent, Permissions::from_mode(0o700))?;
    }

    if path.symlink_metadata().is_ok() {
        if StdUnixStream::connect(path).is_ok() {
            return Err(ServerError::AlreadyRunning {
                path: path.to_path_buf(),
            });
        }
        fs::remove_file(path)?;
    }

    let listener = UnixListener::bind(path)?;
    fs::set_permissions(path, Permissions::from_mode(0o600))?;
    Ok(listener)
}

pub async fn serve(listener: UnixListener, mgr: Arc<Manager>) {
    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                let mgr = Arc::clone(&mgr);
                tokio::spawn(handle_client(stream, mgr));
            }
            Err(err) => {
                tracing::warn!("error aceptando conexión: {err}");
            }
        }
    }
}

async fn handle_client(stream: UnixStream, mgr: Arc<Manager>) {
    let (reader, mut writer) = stream.into_split();
    let mut reader = BufReader::new(reader);
    let (tx, rx_queue, rx_notify) = OutboundTx::new();
    let (pty_tx, mut pty_rx) = mpsc::channel::<Vec<u8>>(CLIENT_OUTBOUND_QUEUE);

    let writer_task = tokio::spawn(async move {
        loop {
            let frames = {
                let mut q = rx_queue.lock().expect("outbound queue poisoned");
                q.drain()
            };
            for frame in frames {
                if let Err(err) = writer.write_all(&frame).await {
                    tracing::debug!("error escribiendo al cliente: {err}");
                    return;
                }
            }
            while let Ok(frame) = pty_rx.try_recv() {
                if let Err(err) = writer.write_all(&frame).await {
                    tracing::debug!("error escribiendo al cliente: {err}");
                    return;
                }
            }
            if let Err(err) = writer.flush().await {
                tracing::debug!("error haciendo flush al cliente: {err}");
                return;
            }
            let closed = rx_queue.lock().expect("outbound queue poisoned").closed;
            if closed {
                break;
            }
            tokio::select! {
                _ = rx_notify.notified() => {}
                maybe = pty_rx.recv() => {
                    match maybe {
                        Some(frame) => {
                            if let Err(err) = writer.write_all(&frame).await {
                                tracing::debug!("error escribiendo al cliente: {err}");
                                return;
                            }
                        }
                        None => break,
                    }
                }
            }
        }
    });

    let mut subs: HashMap<String, JoinHandle<()>> = HashMap::new();
    let mut global_sub: Option<JoinHandle<()>> = None;

    loop {
        match read_msg::<Request>(&mut reader).await {
            Ok(Some(req)) => {
                let resp = match req.method.as_str() {
                    METHOD_SESSION_SUBSCRIBE => handle_subscribe(&mgr, &mut subs, &pty_tx, req),
                    METHOD_SESSION_UNSUBSCRIBE => handle_unsubscribe(&mgr, &mut subs, req),
                    METHOD_SESSION_SUBSCRIBE_ALL => {
                        handle_subscribe_all(&mgr, &mut global_sub, &tx, req)
                    }
                    _ => rpc::dispatch(&mgr, req).await,
                };
                if send_frame(&tx, &resp).await.is_err() {
                    break;
                }
            }
            Ok(None) => break,
            Err(err) => {
                tracing::debug!("conexión cerrada por error de lectura: {err}");
                break;
            }
        }
    }

    if let Some(handle) = global_sub {
        handle.abort();
    }
    for (_, handle) in subs {
        handle.abort();
    }
    drop(pty_tx);
    if let Ok(mut q) = tx.queue.lock() {
        q.close();
    }
    tx.notify.notify_one();
    let _ = writer_task.await;
}

fn handle_subscribe_all(
    mgr: &Manager,
    global_sub: &mut Option<JoinHandle<()>>,
    tx: &OutboundTx,
    req: Request,
) -> Response {
    if let Some(prev) = global_sub.take() {
        prev.abort();
    }

    let mut ev_rx = mgr.subscribe_events();
    let tx = tx.clone();
    let handle = tokio::spawn(async move {
        loop {
            match ev_rx.recv().await {
                Ok(notif) => {
                    if send_frame(&tx, &notif).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    *global_sub = Some(handle);
    Response::ok(req.id, json!({}))
}

fn handle_subscribe(
    mgr: &Manager,
    subs: &mut HashMap<String, JoinHandle<()>>,
    tx: &mpsc::Sender<Vec<u8>>,
    req: Request,
) -> Response {
    let id = req.id;
    let params: IdParams = match serde_json::from_value(req.params) {
        Ok(p) => p,
        Err(e) => {
            return Response::err(
                id,
                RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: format!("Parámetros inválidos: {e}. Revisá el formato del pedido."),
                },
            );
        }
    };

    let session = match mgr.get(&params.id) {
        Ok(s) => s,
        Err(err) => return Response::err(id, err),
    };

    let sid = session.info().id;
    if let Some(prev) = subs.remove(&sid) {
        prev.abort();
    }

    let mut out_rx = session.subscribe_output();
    let tx = tx.clone();
    let task_sid = sid.clone();
    let handle = tokio::spawn(async move {
        loop {
            match out_rx.recv().await {
                Ok(chunk) => {
                    let notif = Notification::new(
                        EVENT_SESSION_OUTPUT,
                        json!(SessionOutputEvent {
                            id: task_sid.clone(),
                            data_b64: STANDARD.encode(&chunk),
                        }),
                    );
                    if send_pty_frame(&tx, &notif).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    let snap = session.snapshot();
                    let notif = Notification::new(
                        METHOD_SESSION_SNAPSHOT,
                        json!(SessionOutputEvent {
                            id: task_sid.clone(),
                            data_b64: STANDARD.encode(&snap),
                        }),
                    );
                    if send_pty_frame(&tx, &notif).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    subs.insert(sid, handle);
    Response::ok(id, json!({}))
}

fn handle_unsubscribe(
    mgr: &Manager,
    subs: &mut HashMap<String, JoinHandle<()>>,
    req: Request,
) -> Response {
    let id = req.id;
    let params: IdParams = match serde_json::from_value(req.params) {
        Ok(p) => p,
        Err(e) => {
            return Response::err(
                id,
                RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: format!("Parámetros inválidos: {e}. Revisá el formato del pedido."),
                },
            );
        }
    };

    let key = mgr
        .get(&params.id)
        .map(|s| s.info().id)
        .unwrap_or(params.id);
    if let Some(handle) = subs.remove(&key) {
        handle.abort();
    }
    Response::ok(id, json!({}))
}

async fn send_frame<T: Serialize>(tx: &OutboundTx, msg: &T) -> Result<(), ()> {
    let mut buf = serde_json::to_vec(msg).map_err(|_| ())?;
    buf.push(b'\n');
    tx.send(buf).await.map_err(|_| ())
}

async fn send_pty_frame<T: Serialize>(tx: &mpsc::Sender<Vec<u8>>, msg: &T) -> Result<(), ()> {
    let mut buf = serde_json::to_vec(msg).map_err(|_| ())?;
    buf.push(b'\n');
    tx.send(buf).await.map_err(|_| ())
}

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::net::UnixStream;

use crate::error::{Error, Result};

static SUBSCRIPTION_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Debug)]
pub struct HerdrEvent {
    pub workspace_id: Option<String>,
}

pub struct HerdrEventStream {
    lines: Lines<BufReader<UnixStream>>,
}

impl HerdrEventStream {
    pub async fn connect(socket_path: &Path) -> Result<Self> {
        let stream =
            UnixStream::connect(socket_path)
                .await
                .map_err(|source| Error::HerdrConnect {
                    path: socket_path.to_path_buf(),
                    source,
                })?;
        let mut reader = BufReader::new(stream);
        let request_id = format!(
            "mergr:events:{}",
            SUBSCRIPTION_ID.fetch_add(1, Ordering::Relaxed)
        );
        let request = json!({
            "id": request_id,
            "method": "events.subscribe",
            "params": {
                "subscriptions": [
                    { "type": "workspace.created" },
                    { "type": "pane.focused" }
                ]
            }
        });
        let mut bytes = serde_json::to_vec(&request).map_err(|source| Error::Json {
            source_name: "Herdr event subscription".to_owned(),
            source,
        })?;
        bytes.push(b'\n');
        reader
            .get_mut()
            .write_all(&bytes)
            .await
            .map_err(Error::HerdrIo)?;

        let mut line = String::new();
        reader.read_line(&mut line).await.map_err(Error::HerdrIo)?;
        if line.is_empty() {
            return Err(Error::HerdrIncompleteResponse);
        }
        let response: Value = serde_json::from_str(&line).map_err(|source| Error::Json {
            source_name: "Herdr event subscription response".to_owned(),
            source,
        })?;
        if let Some(error) = response.get("error") {
            return Err(Error::HerdrResponse {
                code: error
                    .get("code")
                    .and_then(Value::as_str)
                    .unwrap_or("subscription_failed")
                    .to_owned(),
                message: error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("Herdr rejected the event subscription")
                    .to_owned(),
            });
        }
        if response.pointer("/result/type").and_then(Value::as_str) != Some("subscription_started")
        {
            return Err(Error::HerdrIncompleteResponse);
        }

        Ok(Self {
            lines: reader.lines(),
        })
    }

    pub async fn next_event(&mut self) -> Result<Option<HerdrEvent>> {
        loop {
            let Some(line) = self.lines.next_line().await.map_err(Error::HerdrIo)? else {
                return Ok(None);
            };
            let event: Value = serde_json::from_str(&line).map_err(|source| Error::Json {
                source_name: "Herdr event".to_owned(),
                source,
            })?;
            let event_name = event.get("event").and_then(Value::as_str);
            if !matches!(event_name, Some("workspace_created" | "pane_focused")) {
                continue;
            }
            let workspace_id = event
                .pointer("/data/workspace_id")
                .or_else(|| event.pointer("/data/workspace/workspace_id"))
                .and_then(Value::as_str)
                .map(str::to_owned);
            return Ok(Some(HerdrEvent { workspace_id }));
        }
    }
}

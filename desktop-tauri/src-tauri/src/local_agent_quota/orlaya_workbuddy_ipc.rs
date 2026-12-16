use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

type HmacSha256 = Hmac<Sha256>;
const MAX_FRAME: usize = 1024 * 1024;

fn transcript(role: &str, endpoint: &str, client: &str, server: &str) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    for part in [role, "1", endpoint, client, server] {
        let length = u32::try_from(part.len()).ok()?;
        bytes.extend_from_slice(&length.to_be_bytes());
        bytes.extend_from_slice(part.as_bytes());
    }
    Some(bytes)
}

fn proof(ticket: &str, role: &str, endpoint: &str, client: &str, server: &str) -> Option<String> {
    let mut mac = HmacSha256::new_from_slice(ticket.as_bytes()).ok()?;
    mac.update(&transcript(role, endpoint, client, server)?);
    Some(URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes()))
}

fn verify_server(
    ticket: &str,
    endpoint: &str,
    client: &str,
    server: &str,
    signature: &str,
) -> bool {
    let Some(message) = transcript("wbipc-s", endpoint, client, server) else {
        return false;
    };
    let Ok(signature) = URL_SAFE_NO_PAD.decode(signature) else {
        return false;
    };
    let Ok(mut mac) = HmacSha256::new_from_slice(ticket.as_bytes()) else {
        return false;
    };
    mac.update(&message);
    mac.verify_slice(&signature).is_ok()
}

fn response_body(frame: &Value, id: u64) -> Option<Value> {
    if frame.get("id")?.as_u64()? != id || frame.get("error").is_some() {
        return None;
    }
    let result = frame.get("result")?;
    let status = result.get("status")?.as_u64()?;
    if !(200..300).contains(&status) {
        return None;
    }
    let encoded = result.get("body_b64")?.as_str()?;
    if encoded.len() > MAX_FRAME {
        return None;
    }
    serde_json::from_slice(&STANDARD.decode(encoded).ok()?).ok()
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::fs::{self, File};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::os::unix::{
        fs::{FileTypeExt, MetadataExt},
        net::UnixStream,
    };
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    fn owned_private(path: &Path, directory: bool) -> Option<()> {
        let meta = fs::symlink_metadata(path).ok()?;
        let expected_type = if directory {
            meta.is_dir()
        } else {
            meta.is_file()
        };
        if !expected_type
            || meta.file_type().is_symlink()
            || meta.uid() != unsafe { libc::geteuid() }
            || meta.mode() & 0o077 != 0
        {
            return None;
        }
        Some(())
    }

    pub(super) fn discovery_path() -> Option<PathBuf> {
        let root = std::env::var_os("WORKBUDDY_CN_CONFIG_DIR")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .or_else(|| dirs::home_dir().map(|home| home.join(".workbuddy")))?;
        Some(root.join("wbipc/endpoint.json"))
    }

    fn read_discovery(path: &Path) -> Option<(String, String)> {
        owned_private(path.parent()?, true)?;
        owned_private(path, false)?;
        let file = File::open(path).ok()?;
        let mut bytes = Vec::new();
        file.take(16 * 1024 + 1).read_to_end(&mut bytes).ok()?;
        if bytes.len() > 16 * 1024 {
            return None;
        }
        let data: Value = serde_json::from_slice(&bytes).ok()?;
        let endpoint = data.get("endpoint")?.as_str()?.to_owned();
        let ticket = data.get("ticket")?.as_str()?.to_owned();
        if endpoint.is_empty() || ticket.is_empty() || ticket.len() > 1024 {
            return None;
        }
        let socket = Path::new(&endpoint);
        let meta = fs::symlink_metadata(socket).ok()?;
        if !meta.file_type().is_socket() || meta.uid() != unsafe { libc::geteuid() } {
            return None;
        }
        owned_private(socket.parent()?, true)?;
        Some((endpoint, ticket))
    }

    fn send(stream: &mut UnixStream, frame: &Value) -> Option<()> {
        let mut bytes = serde_json::to_vec(frame).ok()?;
        if bytes.len() > MAX_FRAME {
            return None;
        }
        bytes.push(b'\n');
        stream.write_all(&bytes).ok()?;
        Some(())
    }

    fn receive(reader: &mut BufReader<UnixStream>) -> Option<Value> {
        let mut bytes = Vec::new();
        reader
            .take((MAX_FRAME + 1) as u64)
            .read_until(b'\n', &mut bytes)
            .ok()?;
        if bytes.len() > MAX_FRAME || bytes.last() != Some(&b'\n') {
            return None;
        }
        serde_json::from_slice(&bytes).ok()
    }

    fn request_using(discovery: &Path, path: &str, body: &Value) -> Option<Value> {
        let (endpoint, ticket) = read_discovery(discovery)?;
        let socket = UnixStream::connect(&endpoint).ok()?;
        exchange(socket, &endpoint, &ticket, path, body)
    }

    fn exchange(
        socket: UnixStream,
        endpoint: &str,
        ticket: &str,
        path: &str,
        body: &Value,
    ) -> Option<Value> {
        if !matches!(
            path,
            "/billing/meter/get-user-resource-summary"
                | "/v2/billing/meter/get-user-resource-summary"
                | "/billing/meter/get-user-resource"
                | "/billing/meter/checkin-activity-status"
                | "/billing/meter/checkin-status"
                | "/billing/meter/daily-checkin"
        ) {
            return None;
        }
        socket.set_read_timeout(Some(Duration::from_secs(4))).ok()?;
        socket
            .set_write_timeout(Some(Duration::from_secs(4)))
            .ok()?;
        let mut reader = BufReader::new(socket);
        let mut nonce = [0u8; 16];
        getrandom::fill(&mut nonce).ok()?;
        let client = URL_SAFE_NO_PAD.encode(nonce);
        let ticket_id = hex::encode(Sha256::digest(ticket.as_bytes()));
        send(
            reader.get_mut(),
            &json!({"type":"session_hello", "protocol_min":1, "protocol_max":1,
            "client_nonce":client, "ticket_id":&ticket_id[..16], "client":{"kind":"cli", "id":"orlaya"}}),
        )?;
        let challenge = receive(&mut reader)?;
        if challenge.get("type")?.as_str()? != "session_challenge"
            || challenge.get("protocol")?.as_u64()? != 1
        {
            return None;
        }
        let server = challenge.get("server_nonce")?.as_str()?;
        let signature = challenge.get("server_proof")?.as_str()?;
        if server.is_empty()
            || server.len() > 1024
            || !verify_server(ticket, endpoint, &client, server, signature)
        {
            return None;
        }
        let client_proof = proof(ticket, "wbipc-c", endpoint, &client, server)?;
        send(
            reader.get_mut(),
            &json!({"type":"session_prove", "client_proof":client_proof}),
        )?;
        let ack = receive(&mut reader)?;
        if ack.get("type")?.as_str()? != "session_hello_ack" || ack.get("protocol")?.as_u64()? != 1
        {
            return None;
        }
        send(
            reader.get_mut(),
            &json!({"jsonrpc":"2.0", "id":1, "method":"broker/GetPipe", "params":{"pipe":"wb.request"}}),
        )?;
        let pipe = receive(&mut reader)?;
        if pipe.get("id")?.as_u64()? != 1 {
            return None;
        }
        let result = pipe.get("result")?;
        let channel = result.get("channel")?.as_str()?;
        if channel != "c:wb.request"
            || !result
                .get("methods")?
                .as_array()?
                .iter()
                .any(|method| method.as_str() == Some("http.fetch"))
        {
            return None;
        }
        let body = serde_json::to_vec(body).ok()?;
        send(
            reader.get_mut(),
            &json!({"jsonrpc":"2.0", "id":2, "method":format!("{channel}/http.fetch"), "mode":"call",
            "params":{"method":"POST", "path":path, "headers":{"content-type":"application/json"}, "body_b64":STANDARD.encode(body)}}),
        )?;
        response_body(&receive(&mut reader)?, 2)
    }

    pub(super) fn request(path: &str, body: &Value) -> Option<Value> {
        request_using(&discovery_path()?, path, body)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn talks_only_to_authenticated_local_broker() {
            let (client_socket, socket) = UnixStream::pair().unwrap();
            let socket_name = "/tmp/mock.sock".to_string();
            let server = std::thread::spawn(move || {
                socket
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut reader = BufReader::new(socket);
                let hello = receive(&mut reader).unwrap();
                assert_eq!(hello["ticket_id"], "59a0ab33cedf8be7");
                let client = hello["client_nonce"].as_str().unwrap();
                let server_nonce = "synthetic-server";
                let server_proof = proof(
                    "synthetic-ticket",
                    "wbipc-s",
                    &socket_name,
                    client,
                    server_nonce,
                )
                .unwrap();
                send(reader.get_mut(), &json!({"type":"session_challenge","protocol":1,"server_nonce":server_nonce,"server_proof":server_proof})).unwrap();
                let client_proof = receive(&mut reader).unwrap();
                assert_eq!(
                    client_proof["client_proof"],
                    proof(
                        "synthetic-ticket",
                        "wbipc-c",
                        &socket_name,
                        client,
                        server_nonce
                    )
                    .unwrap()
                );
                send(
                    reader.get_mut(),
                    &json!({"type":"session_hello_ack","protocol":1}),
                )
                .unwrap();
                let pipe = receive(&mut reader).unwrap();
                assert_eq!(pipe["params"]["pipe"], "wb.request");
                send(
                    reader.get_mut(),
                    &json!({"id":1,"result":{"channel":"c:wb.request","methods":["http.fetch"]}}),
                )
                .unwrap();
                let call = receive(&mut reader).unwrap();
                assert_eq!(
                    call["params"]["path"],
                    "/billing/meter/get-user-resource-summary"
                );
                assert_eq!(
                    STANDARD
                        .decode(call["params"]["body_b64"].as_str().unwrap())
                        .unwrap(),
                    b"{}"
                );
                send(reader.get_mut(), &json!({"id":2,"result":{"status":200,"body_b64":STANDARD.encode(br#"{"code":0}"#)}})).unwrap();
            });
            assert_eq!(
                exchange(
                    client_socket,
                    "/tmp/mock.sock",
                    "synthetic-ticket",
                    "/billing/meter/get-user-resource-summary",
                    &json!({})
                ),
                Some(json!({"code":0}))
            );
            server.join().unwrap();
        }

        #[test]
        fn rejects_an_unauthenticated_broker_before_sending_a_request() {
            let (client, socket) = UnixStream::pair().unwrap();
            let server = std::thread::spawn(move || {
                socket
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut reader = BufReader::new(socket);
                assert_eq!(receive(&mut reader).unwrap()["type"], "session_hello");
                send(
                    reader.get_mut(),
                    &json!({"type":"session_challenge","protocol":1,
                    "server_nonce":"untrusted","server_proof":"invalid"}),
                )
                .unwrap();
                assert!(receive(&mut reader).is_none());
            });
            assert_eq!(
                exchange(
                    client,
                    "/tmp/mock.sock",
                    "synthetic-ticket",
                    "/billing/meter/daily-checkin",
                    &json!({})
                ),
                None
            );
            server.join().unwrap();
        }
    }
}

#[cfg(unix)]
pub(super) fn request(path: &str, body: &Value) -> Option<Value> {
    platform::request(path, body)
}

#[cfg(unix)]
pub(super) fn has_endpoint_discovery() -> bool {
    platform::discovery_path().is_some_and(|path| path.is_file())
}

#[cfg(not(unix))]
pub(super) fn request(_path: &str, _body: &Value) -> Option<Value> {
    None
}

#[cfg(not(unix))]
pub(super) fn has_endpoint_discovery() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn server_proof_binds_endpoint_and_both_nonces() {
        let signature = "IXaYyItFjrblkkTUKKb2qB2Khm9CK4KKe3golyhBd9Q";
        assert_eq!(
            proof(
                "synthetic-ticket",
                "wbipc-s",
                "/tmp/mock.sock",
                "client-nonce",
                "server-nonce"
            )
            .as_deref(),
            Some(signature)
        );
        assert!(verify_server(
            "synthetic-ticket",
            "/tmp/mock.sock",
            "client-nonce",
            "server-nonce",
            signature
        ));
        assert!(!verify_server(
            "synthetic-ticket",
            "/tmp/other.sock",
            "client-nonce",
            "server-nonce",
            signature
        ));
        assert!(!verify_server(
            "synthetic-ticket",
            "/tmp/mock.sock",
            "client-nonce",
            "wrong",
            signature
        ));
    }
    #[test]
    fn accepts_only_matching_successful_response() {
        let good =
            json!({"id":2,"result":{"status":200,"body_b64":STANDARD.encode(br#"{"code":0}"#)}});
        assert_eq!(response_body(&good, 2), Some(json!({"code":0})));
        assert_eq!(response_body(&good, 3), None);
        assert_eq!(
            response_body(
                &json!({"id":2,"result":{"status":302,"body_b64":"e30="}}),
                2
            ),
            None
        );
    }
}

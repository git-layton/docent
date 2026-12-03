//! Local-first mail layer.
//!
//! Connects to standard IMAP/SMTP using **app-specific passwords**, which sidestep the provider
//! web-login walls entirely (the thing that blocked the embedded webview). No OAuth, no proprietary
//! API — just open protocols the user controls. Credentials live in the macOS Keychain (added next
//! to the existing browser-password keychain usage).
//!
//! This first slice is a connection probe: verify credentials and report the INBOX message count.
//! Fetch (read) and SMTP (send) build on the same provider presets.

/// IMAP host/port for a known provider.
///
/// Gmail and iCloud both expose standard IMAPS on 993 and accept app-specific passwords.
fn imap_endpoint(provider: &str) -> Result<(&'static str, u16), String> {
    match provider.to_ascii_lowercase().as_str() {
        "gmail" | "google" => Ok(("imap.gmail.com", 993)),
        "icloud" | "apple" | "me" => Ok(("imap.mail.me.com", 993)),
        other => Err(format!(
            "unknown mail provider '{other}' (expected 'gmail' or 'icloud')"
        )),
    }
}

/// Resolve the saved app-specific password for an account from the macOS Keychain (SEC-KEYCHAIN).
/// Keyed by `mail:<email>` — the host ProfileSettingsModal saves under. Resolving here means the
/// secret never crosses the JS↔Rust boundary: no mail_* command takes a `password` param anymore.
#[cfg(target_os = "macos")]
fn mail_password(email: &str) -> Result<String, String> {
    crate::keychain_impl::get(&format!("mail:{email}"))
        .map(|(_user, password)| password)
        .ok_or_else(|| format!("No saved password for {email}. Reconnect the account in Settings."))
}
#[cfg(not(target_os = "macos"))]
fn mail_password(_email: &str) -> Result<String, String> {
    Err("mail is only supported on macOS".to_string())
}

struct XOAuth2 {
    user: String,
    token: String,
}

impl imap::Authenticator for XOAuth2 {
    type Response = Vec<u8>;
    #[allow(unused_variables)]
    fn process(&self, data: &[u8]) -> Self::Response {
        format!("user={}\x01auth=Bearer {}\x01\x01", self.user, self.token).into_bytes()
    }
}

fn resolve_imap_credentials(email: &str, password: Option<String>) -> Result<(String, bool), String> {
    let raw = match password {
        Some(p) if !p.trim().is_empty() => p,
        _ => mail_password(email)?,
    };

    if raw.starts_with("oauth2:") {
        let parts: Vec<&str> = raw.splitn(4, ':').collect();
        if parts.len() != 4 {
            return Err("Invalid OAuth2 payload".into());
        }
        let client_id = parts[1];
        let client_secret = parts[2];
        let refresh_token = parts[3];

        let client_http = reqwest::blocking::Client::new();
        let res = client_http.post("https://oauth2.googleapis.com/token")
            .form(&[
                ("client_id", client_id),
                ("client_secret", client_secret),
                ("refresh_token", refresh_token),
                ("grant_type", "refresh_token"),
            ])
            .send()
            .map_err(|e| format!("Failed to refresh OAuth token: {e}"))?;

        let token_data: serde_json::Value = res.json().map_err(|e| format!("Failed to parse token response: {e}"))?;
        let access_token = token_data.get("access_token")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "No access token in response".to_string())?;

        Ok((access_token.to_string(), true))
    } else {
        Ok((raw, false))
    }
}

fn connect_imap(
    provider: &str,
    email: &str,
    password: Option<String>,
) -> Result<imap::Session<native_tls::TlsStream<std::net::TcpStream>>, String> {
    let (resolved_password, is_oauth) = resolve_imap_credentials(email, password)?;
    let (host, port) = imap_endpoint(provider)?;
    let tls = native_tls::TlsConnector::builder()
        .build()
        .map_err(|e| format!("TLS init failed: {e}"))?;
    let client = imap::connect((host, port), host, &tls)
        .map_err(|e| format!("could not reach {host}:{port}: {e}"))?;

    if is_oauth {
        client.authenticate("XOAUTH2", &XOAuth2 { user: email.to_string(), token: resolved_password })
            .map_err(|(e, _)| format!("XOAUTH2 rejected: {e}"))
    } else {
        client.login(email, resolved_password)
            .map_err(|(e, _)| format!("login rejected: {e}"))
    }
}


/// Verify IMAP credentials by logging in and selecting INBOX. Returns the message count on success.
///
/// `imap` is a blocking client, so the work runs on a blocking thread to keep the async runtime free.
#[tauri::command]
pub async fn mail_test_connection(
    provider: String,
    email: String,
    // Pre-save probe: the connect form passes the just-typed password so we can validate BEFORE writing
    // the Keychain (never clobbering a previously-good credential). None ⇒ resolve the saved password
    // from the Keychain (re-testing an already-connected account).
    password: Option<String>,
) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<u32, String> {
        let mut session = connect_imap(&provider, &email, password)?;
        let mailbox = session
            .select("INBOX")
            .map_err(|e| format!("could not open INBOX: {e}"))?;
        let _ = session.logout();
        Ok(mailbox.exists)
    })
    .await
    .map_err(|e| format!("mail task failed: {e}"))?
}

/// A single message header for the inbox list. Returned newest-first.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailHeader {
    uid: u32,
    from_name: String,
    from_email: String,
    subject: String,
    date: String,
    seen: bool,
    flagged: bool,
}

/// Decode RFC 2047 "encoded-word" header text: `=?UTF-8?Q?Hi_there?=` -> `Hi there`.
///
/// IMAP ENVELOPE hands back raw header bytes, so any non-ASCII subject or sender name arrives
/// still encoded. Reading them as lossy UTF-8 put things like
///
/// ```text
/// =?UTF-8?Q?Open_Up!_=F0=9F=93=A9_New_Deals_Just_Dropped?=
/// ```
///
/// (fenced as `text`, not indented — an indented block in a doc comment is a RUST code block to
/// rustdoc, which then tries to compile an encoded-word as source and fails the doctest run)
///
/// straight into the inbox list — and now into the mail capability, which feeds those subjects to
/// the model, so it would be reasoning over mojibake as well as displaying it.
///
/// Written out rather than pulled from mail_parser because only this one transformation is needed
/// and it is worth having under test: the failure mode is silent and cosmetic-looking right up
/// until a model quotes it back at you.
pub fn decode_mime_header(raw: &str) -> String {
    use base64::Engine;

    // Adjacent encoded-words separated only by whitespace are one run; the whitespace between them
    // is an artifact of line folding and must be dropped, or every decoded subject gains stray
    // spaces mid-word.
    let mut out = String::new();
    let mut rest = raw;
    let mut last_was_encoded = false;

    while let Some(start) = rest.find("=?") {
        let (before, tail) = rest.split_at(start);
        // Whitespace between two encoded words is padding, not content.
        if !(last_was_encoded && before.trim().is_empty() && !before.is_empty()) {
            out.push_str(before);
        }

        // =?charset?encoding?payload?=
        let body = &tail[2..];
        let Some(c1) = body.find('?') else { out.push_str(tail); return out };
        let after_charset = &body[c1 + 1..];
        let Some(c2) = after_charset.find('?') else { out.push_str(tail); return out };
        let encoding = after_charset[..c2].to_ascii_uppercase();
        let payload_and_rest = &after_charset[c2 + 1..];
        let Some(end) = payload_and_rest.find("?=") else { out.push_str(tail); return out };
        let payload = &payload_and_rest[..end];

        let decoded: Option<String> = match encoding.as_str() {
            "B" => base64::engine::general_purpose::STANDARD
                .decode(payload)
                .ok()
                .map(|b| String::from_utf8_lossy(&b).to_string()),
            "Q" => {
                // Q-encoding is quoted-printable with one extra rule: `_` means space.
                let mut bytes: Vec<u8> = Vec::with_capacity(payload.len());
                let mut chars = payload.bytes().peekable();
                while let Some(b) = chars.next() {
                    match b {
                        b'_' => bytes.push(b' '),
                        b'=' => {
                            let h1 = chars.next();
                            let h2 = chars.next();
                            match (h1, h2) {
                                (Some(a), Some(c)) => {
                                    let hex = [a, c];
                                    match u8::from_str_radix(&String::from_utf8_lossy(&hex), 16) {
                                        Ok(v) => bytes.push(v),
                                        // Malformed escape: keep it literally rather than losing it.
                                        Err(_) => { bytes.push(b'='); bytes.push(a); bytes.push(c); }
                                    }
                                }
                                _ => bytes.push(b'='),
                            }
                        }
                        other => bytes.push(other),
                    }
                }
                Some(String::from_utf8_lossy(&bytes).to_string())
            }
            _ => None,
        };

        match decoded {
            Some(text) => { out.push_str(&text); last_was_encoded = true; }
            None => {
                // Unknown encoding, or a payload that will not decode: put back the WHOLE
                // encoded-word, not just its payload. Echoing only the payload silently ate the
                // `=?charset?enc?` prefix, so an undecodable header came out mangled rather than
                // merely undecoded — worse than leaving it alone, which was the entire point of
                // this branch.
                let word_len = 2 + c1 + 1 + c2 + 1 + end + 2;
                out.push_str(&tail[..word_len]);
                last_was_encoded = false;
            }
        }
        rest = &payload_and_rest[end + 2..];
    }
    out.push_str(rest);
    out
}

/// Fetch the most recent `limit` headers from INBOX (ENVELOPE + flags only — cheap, no bodies).

#[tauri::command]
pub async fn mail_fetch_recent(
    provider: String,
    email: String,
    limit: u32,
) -> Result<Vec<MailHeader>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<MailHeader>, String> {
        let mut session = connect_imap(&provider, &email, None)?;
        let mailbox = session
            .select("INBOX")
            .map_err(|e| format!("could not open INBOX: {e}"))?;

        let total = mailbox.exists;
        if total == 0 {
            let _ = session.logout();
            return Ok(Vec::new());
        }

        // Sequence numbers are oldest→newest, so the last `want` are the most recent.
        let want = limit.max(1);
        let start = if total > want { total - want + 1 } else { 1 };
        let seq = format!("{start}:{total}");
        let fetches = session
            .fetch(seq, "(UID ENVELOPE FLAGS)")
            .map_err(|e| format!("fetch failed: {e}"))?;

        let mut out: Vec<MailHeader> = Vec::with_capacity(fetches.len());
        for msg in fetches.iter() {
            let seen = msg
                .flags()
                .iter()
                .any(|f| matches!(f, imap::types::Flag::Seen));
            let flagged = msg
                .flags()
                .iter()
                .any(|f| matches!(f, imap::types::Flag::Flagged));
            let env = msg.envelope();
            let subject = env
                .and_then(|e| e.subject)
                .map(|b| decode_mime_header(String::from_utf8_lossy(b).trim()))
                .unwrap_or_default();
            let date = env
                .and_then(|e| e.date)
                .map(|b| String::from_utf8_lossy(b).to_string())
                .unwrap_or_default();
            let (from_name, from_email) = env
                .and_then(|e| e.from.as_ref())
                .and_then(|v| v.first())
                .map(|a| {
                    let name = a
                        .name
                        .map(|b| decode_mime_header(String::from_utf8_lossy(b).trim()))
                        .unwrap_or_default();
                    let mbox = a
                        .mailbox
                        .map(|b| String::from_utf8_lossy(b).to_string())
                        .unwrap_or_default();
                    let h = a
                        .host
                        .map(|b| String::from_utf8_lossy(b).to_string())
                        .unwrap_or_default();
                    let em = if mbox.is_empty() || h.is_empty() {
                        String::new()
                    } else {
                        format!("{mbox}@{h}")
                    };
                    (name, em)
                })
                .unwrap_or_default();
            out.push(MailHeader {
                uid: msg.uid.unwrap_or(0),
                from_name,
                from_email,
                subject,
                date,
                seen,
                flagged,
            });
        }
        let _ = session.logout();
        out.reverse(); // newest first
        Ok(out)
    })
    .await
    .map_err(|e| format!("mail task failed: {e}"))?
}

/// Search INBOX for `query` and fetch the most recent `limit` headers of the matches.
#[tauri::command]
pub async fn mail_search(
    provider: String,
    email: String,
    query: String,
    limit: u32,
) -> Result<Vec<MailHeader>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<MailHeader>, String> {
        let mut session = connect_imap(&provider, &email, None)?;
        session
            .select("INBOX")
            .map_err(|e| format!("could not open INBOX: {e}"))?;

        // IMAP SEARCH requires safe strings; we'll format a basic TEXT search.
        // We sanitize quotes out of the query to prevent injection.
        let safe_query = query.replace('"', "");
        let search_str = format!("TEXT \"{}\"", safe_query);
        let mut matching_seqs: Vec<u32> = session
            .search(search_str)
            .map_err(|e| format!("search failed: {e}"))?
            .into_iter()
            .collect();

        if matching_seqs.is_empty() {
            let _ = session.logout();
            return Ok(Vec::new());
        }

        matching_seqs.sort_unstable(); // oldest first
                                       // Take the latest `limit`
        let want = limit.max(1) as usize;
        let start_idx = matching_seqs.len().saturating_sub(want);
        let recent_seqs = &matching_seqs[start_idx..];

        // Format for fetch: "seq1,seq2,seq3"
        let seq_str = recent_seqs
            .iter()
            .map(|s| s.to_string())
            .collect::<Vec<_>>()
            .join(",");

        let fetches = session
            .fetch(seq_str, "(UID ENVELOPE FLAGS)")
            .map_err(|e| format!("fetch failed: {e}"))?;

        let mut out: Vec<MailHeader> = Vec::with_capacity(fetches.len());
        for msg in fetches.iter() {
            let seen = msg
                .flags()
                .iter()
                .any(|f| matches!(f, imap::types::Flag::Seen));
            let flagged = msg
                .flags()
                .iter()
                .any(|f| matches!(f, imap::types::Flag::Flagged));
            let env = msg.envelope();
            let subject = env
                .and_then(|e| e.subject)
                .map(|b| decode_mime_header(String::from_utf8_lossy(b).trim()))
                .unwrap_or_default();
            let date = env
                .and_then(|e| e.date)
                .map(|b| String::from_utf8_lossy(b).to_string())
                .unwrap_or_default();
            let (from_name, from_email) = env
                .and_then(|e| e.from.as_ref())
                .and_then(|v| v.first())
                .map(|a| {
                    let name = a
                        .name
                        .map(|b| decode_mime_header(String::from_utf8_lossy(b).trim()))
                        .unwrap_or_default();
                    let mbox = a
                        .mailbox
                        .map(|b| String::from_utf8_lossy(b).to_string())
                        .unwrap_or_default();
                    let h = a
                        .host
                        .map(|b| String::from_utf8_lossy(b).to_string())
                        .unwrap_or_default();
                    let em = if mbox.is_empty() || h.is_empty() {
                        String::new()
                    } else {
                        format!("{mbox}@{h}")
                    };
                    (name, em)
                })
                .unwrap_or_default();
            out.push(MailHeader {
                uid: msg.uid.unwrap_or(0),
                from_name,
                from_email,
                subject,
                date,
                seen,
                flagged,
            });
        }
        let _ = session.logout();
        out.sort_by_key(|m| std::cmp::Reverse(m.uid)); // newest first
        Ok(out)
    })
    .await
    .map_err(|e| format!("mail task failed: {e}"))?
}

/// Parsed body + the header fields a reply needs.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailBody {
    from_name: String,
    from_email: String,
    to: Vec<String>,
    cc: Vec<String>,
    subject: String,
    message_id: String,
    text: String,
    html: String,
}

/// Collect the email addresses out of a parsed address header (To/Cc/From).
fn addr_emails(addr: Option<&mail_parser::Address>) -> Vec<String> {
    addr.map(|a| {
        a.iter()
            .filter_map(|x| x.address().map(|s| s.to_string()))
            .collect()
    })
    .unwrap_or_default()
}

/// Fetch and parse one message's body by UID. `mail-parser` handles MIME/multipart/encoding,
/// so `text` is the decoded plain-text part and `html` the HTML part (either may be empty).
#[tauri::command]
pub async fn mail_fetch_body(
    provider: String,
    email: String,
    uid: u32,
) -> Result<MailBody, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<MailBody, String> {
        let mut session = connect_imap(&provider, &email, None)?;
        session
            .select("INBOX")
            .map_err(|e| format!("could not open INBOX: {e}"))?;

        let fetches = session
            .uid_fetch(uid.to_string(), "(RFC822)")
            .map_err(|e| format!("fetch failed: {e}"))?;
        let msg = fetches
            .iter()
            .next()
            .ok_or_else(|| "message not found".to_string())?;
        let raw = msg.body().ok_or_else(|| "no body returned".to_string())?;

        let parsed = mail_parser::MessageParser::default()
            .parse(raw)
            .ok_or_else(|| "could not parse message".to_string())?;
        let text = parsed
            .body_text(0)
            .map(|c| c.to_string())
            .unwrap_or_default();
        let html = parsed
            .body_html(0)
            .map(|c| c.to_string())
            .unwrap_or_default();
        let from = parsed.from().and_then(|a| a.first());
        let from_name = from.and_then(|a| a.name()).unwrap_or_default().to_string();
        let from_email = from
            .and_then(|a| a.address())
            .unwrap_or_default()
            .to_string();
        let to = addr_emails(parsed.to());
        let cc = addr_emails(parsed.cc());
        let subject = parsed.subject().unwrap_or_default().to_string();
        let message_id = parsed.message_id().unwrap_or_default().to_string();

        let _ = session.logout();
        Ok(MailBody {
            from_name,
            from_email,
            to,
            cc,
            subject,
            message_id,
            text,
            html,
        })
    })
    .await
    .map_err(|e| format!("mail task failed: {e}"))?
}

/// One sent message's plain-text body — used to learn the user's writing voice ("write like me").
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SentMail {
    text: String,
    to: Vec<String>, // recipient addresses — lets "write like me" learn a per-recipient voice
}

/// Candidate Sent-folder names per provider (IMAP servers name this mailbox differently).
fn sent_mailbox_candidates(provider: &str) -> &'static [&'static str] {
    match provider.to_ascii_lowercase().as_str() {
        "gmail" | "google" => &["[Gmail]/Sent Mail", "Sent Mail", "Sent"],
        "icloud" | "apple" | "me" => &["Sent Messages", "Sent"],
        _ => &["Sent", "Sent Items", "Sent Messages"],
    }
}

/// Fetch the plain-text bodies of the most recent `limit` messages the user SENT, for voice learning.
/// Tries provider-specific Sent-folder names and uses the first that opens. Returns newest-first.
#[tauri::command]
pub async fn mail_fetch_sent(
    provider: String,
    email: String,
    limit: u32,
) -> Result<Vec<SentMail>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<SentMail>, String> {
        let mut session = connect_imap(&provider, &email, None)?;

        // Open the first Sent folder that exists for this provider.
        let mut total = 0u32;
        let mut opened = false;
        for name in sent_mailbox_candidates(&provider) {
            if let Ok(mb) = session.select(name) {
                total = mb.exists;
                opened = true;
                break;
            }
        }
        if !opened {
            let _ = session.logout();
            return Err("could not open a Sent folder for this account".to_string());
        }
        if total == 0 {
            let _ = session.logout();
            return Ok(Vec::new());
        }

        let want = limit.max(1);
        let start = if total > want { total - want + 1 } else { 1 };
        let seq = format!("{start}:{total}");
        let fetches = session
            .fetch(seq, "(RFC822)")
            .map_err(|e| format!("fetch failed: {e}"))?;

        let mut out: Vec<SentMail> = Vec::new();
        for msg in fetches.iter() {
            if let Some(raw) = msg.body() {
                if let Some(parsed) = mail_parser::MessageParser::default().parse(raw) {
                    let text = parsed
                        .body_text(0)
                        .map(|c| c.to_string())
                        .unwrap_or_default();
                    let trimmed = text.trim();
                    if !trimmed.is_empty() {
                        out.push(SentMail {
                            text: trimmed.to_string(),
                            to: addr_emails(parsed.to()),
                        });
                    }
                }
            }
        }
        let _ = session.logout();
        out.reverse(); // newest first
        Ok(out)
    })
    .await
    .map_err(|e| format!("mail task failed: {e}"))?
}

/// Set or clear the \Seen flag on a message (mark read / unread).
#[tauri::command]
pub async fn mail_set_seen(
    provider: String,
    email: String,
    uid: u32,
    seen: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let mut session = connect_imap(&provider, &email, None)?;
        session
            .select("INBOX")
            .map_err(|e| format!("could not open INBOX: {e}"))?;
        let query = if seen {
            "+FLAGS (\\Seen)"
        } else {
            "-FLAGS (\\Seen)"
        };
        session
            .uid_store(uid.to_string(), query)
            .map_err(|e| format!("store failed: {e}"))?;
        let _ = session.logout();
        Ok(())
    })
    .await
    .map_err(|e| format!("mail task failed: {e}"))?
}

/// Set or clear the \Flagged flag on a message (star / unstar).
#[tauri::command]
pub async fn mail_set_flagged(
    provider: String,
    email: String,
    uid: u32,
    flagged: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let mut session = connect_imap(&provider, &email, None)?;
        session
            .select("INBOX")
            .map_err(|e| format!("could not open INBOX: {e}"))?;
        let query = if flagged {
            "+FLAGS (\\Flagged)"
        } else {
            "-FLAGS (\\Flagged)"
        };
        session
            .uid_store(uid.to_string(), query)
            .map_err(|e| format!("store failed: {e}"))?;
        let _ = session.logout();
        Ok(())
    })
    .await
    .map_err(|e| format!("mail task failed: {e}"))?
}

/// Count unread (UNSEEN) messages in INBOX — cheap SEARCH, no envelopes fetched.
#[tauri::command]
pub async fn mail_unread_count(provider: String, email: String) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<u32, String> {
        let mut session = connect_imap(&provider, &email, None)?;
        session
            .select("INBOX")
            .map_err(|e| format!("could not open INBOX: {e}"))?;
        let unseen = session
            .search("UNSEEN")
            .map_err(|e| format!("search failed: {e}"))?;
        let _ = session.logout();
        Ok(unseen.len() as u32)
    })
    .await
    .map_err(|e| format!("mail task failed: {e}"))?
}

/// Delete a message — move it to the provider's Trash, falling back to \Deleted + expunge.
#[tauri::command]
pub async fn mail_delete(provider: String, email: String, uid: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let mut session = connect_imap(&provider, &email, None)?;
        session
            .select("INBOX")
            .map_err(|e| format!("could not open INBOX: {e}"))?;
        let trash = match provider.to_ascii_lowercase().as_str() {
            "gmail" | "google" => "[Gmail]/Trash",
            _ => "Deleted Messages", // iCloud
        };
        let uid_s = uid.to_string();
        if session.uid_mv(&uid_s, trash).is_err() {
            // Fallback: flag deleted in INBOX and expunge.
            session
                .uid_store(&uid_s, "+FLAGS (\\Deleted)")
                .map_err(|e| format!("delete-flag failed: {e}"))?;
            session
                .expunge()
                .map_err(|e| format!("expunge failed: {e}"))?;
        }
        let _ = session.logout();
        Ok(())
    })
    .await
    .map_err(|e| format!("mail task failed: {e}"))?
}

/// Archive a message — move it to the provider's Archive folder.
#[tauri::command]
pub async fn mail_archive(provider: String, email: String, uid: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let mut session = connect_imap(&provider, &email, None)?;
        session
            .select("INBOX")
            .map_err(|e| format!("could not open INBOX: {e}"))?;
        let archive = match provider.to_ascii_lowercase().as_str() {
            "gmail" | "google" => "[Gmail]/All Mail",
            _ => "Archive", // iCloud and others
        };
        let uid_s = uid.to_string();
        if session.uid_mv(&uid_s, archive).is_err() {
            return Err(format!("could not move message {} to archive folder '{}'", uid, archive));
        }
        let _ = session.logout();
        Ok(())
    })
    .await
    .map_err(|e| format!("mail task failed: {e}"))?
}

/// SMTP endpoint: (host, use_starttls). Gmail uses implicit TLS on 465; iCloud uses STARTTLS on 587.
fn smtp_endpoint(provider: &str) -> Result<(&'static str, bool), String> {
    match provider.to_ascii_lowercase().as_str() {
        "gmail" | "google" => Ok(("smtp.gmail.com", false)),
        "icloud" | "apple" | "me" => Ok(("smtp.mail.me.com", true)),
        other => Err(format!("unknown mail provider '{other}'")),
    }
}

/// Send a message (new / reply / reply-all) via SMTP using the stored app password.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn mail_send(
    provider: String,
    email: String,
    to: Vec<String>,
    cc: Vec<String>,
    subject: String,
    body: String,
    in_reply_to: Option<String>,
    attachment_b64: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        use lettre::message::{Mailbox, MultiPart, SinglePart, Attachment, header::ContentType};
        use lettre::transport::smtp::authentication::Credentials;
        use lettre::{Message, SmtpTransport, Transport};

        if to.is_empty() {
            return Err("no recipients".to_string());
        }
        let from_mbox: Mailbox = email
            .parse()
            .map_err(|e| format!("bad from address: {e}"))?;
        let mut builder = Message::builder().from(from_mbox).subject(subject);
        for t in &to {
            builder = builder.to(t
                .parse::<Mailbox>()
                .map_err(|e| format!("bad recipient '{t}': {e}"))?);
        }
        for c in &cc {
            if c.trim().is_empty() {
                continue;
            }
            builder = builder.cc(c
                .parse::<Mailbox>()
                .map_err(|e| format!("bad cc '{c}': {e}"))?);
        }
        if let Some(id) = in_reply_to.filter(|s| !s.is_empty()) {
            // RFC wants the message-id in angle brackets; mail-parser strips them.
            let id = if id.starts_with('<') {
                id
            } else {
                format!("<{id}>")
            };
            builder = builder.in_reply_to(id.clone()).references(id);
        }
        let mut multipart = MultiPart::mixed().singlepart(SinglePart::plain(body));
        if let Some(b64) = attachment_b64.filter(|s| !s.is_empty()) {
            use base64::{engine::general_purpose, Engine as _};
            if let Ok(bytes) = general_purpose::STANDARD.decode(b64) {
                let attachment = Attachment::new("screenshot.png".to_string())
                    .body(bytes, ContentType::parse("image/png").unwrap());
                multipart = multipart.singlepart(attachment);
            }
        }
        let message = builder
            .multipart(multipart)
            .map_err(|e| format!("could not build message: {e}"))?;

        let password = mail_password(&email)?;
        let (host, starttls) = smtp_endpoint(&provider)?;
        let creds = Credentials::new(email.clone(), password.clone());
        let mailer = if starttls {
            SmtpTransport::starttls_relay(host)
                .map_err(|e| format!("smtp setup: {e}"))?
                .credentials(creds)
                .build()
        } else {
            SmtpTransport::relay(host)
                .map_err(|e| format!("smtp setup: {e}"))?
                .credentials(creds)
                .build()
        };
        mailer
            .send(&message)
            .map_err(|e| format!("send failed: {e}"))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("mail task failed: {e}"))?
}


#[cfg(test)]
mod header_decode_tests {
    use super::decode_mime_header;

    #[test]
    fn decodes_the_subject_that_was_showing_raw_in_the_inbox() {
        // Copied from the running app's inbox list.
        assert_eq!(
            decode_mime_header("=?UTF-8?Q?Open_Up!_=F0=9F=93=A9_New_Deals_Just_Dropped?="),
            "Open Up! 📩 New Deals Just Dropped",
        );
    }

    #[test]
    fn decodes_base64_encoded_words() {
        assert_eq!(decode_mime_header("=?UTF-8?B?SGVsbG8gd29ybGQ=?="), "Hello world");
    }

    #[test]
    fn underscore_is_a_space_in_Q_encoding_but_not_elsewhere() {
        // The rule that separates Q-encoding from plain quoted-printable.
        assert_eq!(decode_mime_header("=?UTF-8?Q?a_b?="), "a b");
        assert_eq!(decode_mime_header("plain_text"), "plain_text");
    }

    #[test]
    fn joins_adjacent_encoded_words_without_inserting_a_space() {
        // Long headers are folded into several encoded-words; the whitespace between them is an
        // artifact of folding, not content. Keeping it puts a space inside a word.
        assert_eq!(decode_mime_header("=?UTF-8?Q?Hello?= =?UTF-8?Q?World?="), "HelloWorld");
    }

    #[test]
    fn keeps_the_space_between_an_encoded_word_and_plain_text() {
        // The previous rule must not eat real spaces in mixed headers.
        assert_eq!(decode_mime_header("=?UTF-8?Q?Re=3A?= your invoice"), "Re: your invoice");
    }

    #[test]
    fn passes_ordinary_subjects_through_untouched() {
        assert_eq!(decode_mime_header("Reserve your ride in advance"), "Reserve your ride in advance");
        assert_eq!(decode_mime_header(""), "");
    }

    #[test]
    fn shows_the_original_rather_than_nothing_when_it_cannot_decode() {
        // A blank subject is worse than a visibly odd one — it looks like the mail has no subject.
        let weird = "=?UTF-8?X?unknown-encoding?=";
        assert_eq!(decode_mime_header(weird), weird);
        assert!(!decode_mime_header("=?UTF-8?B?!!!not-base64!!!?=").is_empty());
    }

    #[test]
    fn never_panics_on_a_truncated_or_malformed_header() {
        for junk in ["=?", "=?UTF-8?", "=?UTF-8?Q?", "=?UTF-8?Q?abc", "=?=?=?", "=?UTF-8?Q?=?="] {
            let _ = decode_mime_header(junk);
        }
    }
}

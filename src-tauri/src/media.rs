//! Windows media integration: the home page's now-playing bar and its
//! previous / play-pause / next buttons, plus pausing whatever media is
//! playing while a takeover is up, so the chime can
//! be heard, and resumes only what we paused when it's dismissed.
//!
//! Uses the Windows system media transport controls — the same sessions the
//! volume flyout lists (Spotify, Chrome/Edge tabs, VLC, ...). Entirely
//! best-effort: every failure is logged and swallowed, since this must never
//! block or break a takeover. Non-Windows builds are a no-op.

use crate::scheduler::lock_recover;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;

#[derive(Default)]
pub struct MediaState {
    /// `SourceAppUserModelId`s of the sessions WE paused — resume touches
    /// exactly these, so anything the user had already paused stays paused.
    paused_by_us: Mutex<Vec<String>>,
    art: Mutex<ArtCache>,
}

/// How many polls re-read the album art after a track change. Players often
/// publish the new title a moment before the new thumbnail, so trusting the
/// very first read could leave the previous song's art stuck on screen.
const ART_SETTLE_READS: u8 = 3;

#[derive(Default)]
struct ArtCache {
    track_key: String,
    reads: u8,
    art: Option<String>,
}

impl ArtCache {
    /// The art for `track_key`, calling `read` only while it's still missing
    /// or hasn't settled — so polling doesn't re-encode the image forever.
    fn resolve(&mut self, track_key: &str, read: impl FnOnce() -> Option<String>) -> Option<String> {
        if self.track_key != track_key {
            *self = ArtCache { track_key: track_key.to_string(), ..ArtCache::default() };
        }
        if self.reads < ART_SETTLE_READS {
            if let Some(art) = read() {
                self.art = Some(art);
                self.reads += 1;
            }
        }
        self.art.clone()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    pub title: String,
    pub artist: String,
    pub playing: bool,
    pub can_previous: bool,
    pub can_next: bool,
    pub can_play_pause: bool,
    /// A `data:` URL, which the page's CSP already allows for images.
    pub art: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MediaAction {
    TogglePlayPause,
    Next,
    Previous,
}

/// The thumbnail's content type comes from another app, so only a plain
/// `image/<subtype>` is allowed into the data URL.
fn mime_from_content_type(content_type: &str) -> &str {
    match content_type.strip_prefix("image/") {
        Some(sub) if !sub.is_empty() && sub.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c)) => {
            content_type
        }
        _ => "image/png",
    }
}

/// What Windows considers the current media session, or `None` when no app is
/// offering one. Blocks on WinRT, so call it off the UI thread.
pub fn now_playing(state: &MediaState) -> Option<NowPlaying> {
    platform::now_playing(state)
}

/// Blocks on WinRT, so call it off the UI thread.
pub fn control(action: MediaAction) {
    platform::control(action);
}

/// Pure so it's testable without WinRT: of `(app id, is playing)` pairs, the
/// ids worth pausing.
pub fn sessions_to_pause(sessions: &[(String, bool)]) -> Vec<String> {
    sessions
        .iter()
        .filter(|(_, playing)| *playing)
        .map(|(id, _)| id.clone())
        .collect()
}

/// Pauses every currently-playing session and remembers which ones.
pub fn pause_playing(state: &MediaState) {
    let paused = platform::pause_all_playing();
    *lock_recover(&state.paused_by_us) = paused;
}

/// Resumes exactly the sessions `pause_playing` paused, then forgets them.
/// A no-op when nothing was paused, so it's safe to call unconditionally.
pub fn resume_paused(state: &MediaState) {
    let ids = std::mem::take(&mut *lock_recover(&state.paused_by_us));
    if !ids.is_empty() {
        platform::resume(&ids);
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::{mime_from_content_type, sessions_to_pause, MediaAction, MediaState, NowPlaying};
    use crate::scheduler::lock_recover;
    use base64::Engine;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionMediaProperties as MediaProperties,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    use windows::Storage::Streams::DataReader;

    const MAX_ART_BYTES: u64 = 5 * 1024 * 1024;

    fn current_session() -> Option<Session> {
        let manager = match Manager::RequestAsync().and_then(|op| op.join()) {
            Ok(m) => m,
            Err(e) => {
                eprintln!("media: couldn't reach the media controls: {e}");
                return None;
            }
        };
        // An error here just means no app currently has a media session.
        manager.GetCurrentSession().ok()
    }

    /// `None` for no art, or art that can't be read yet — the next poll retries.
    fn read_art(properties: &MediaProperties) -> Option<String> {
        let stream = properties.Thumbnail().ok()?.OpenReadAsync().ok()?.join().ok()?;
        let size = stream.Size().ok()?;
        if size == 0 || size > MAX_ART_BYTES {
            return None;
        }
        let content_type = stream.ContentType().ok()?.to_string();
        let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0).ok()?).ok()?;
        let loaded = reader.LoadAsync(size as u32).ok()?.join().ok()?;
        let mut bytes = vec![0u8; loaded as usize];
        reader.ReadBytes(&mut bytes).ok()?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        Some(format!("data:{};base64,{encoded}", mime_from_content_type(&content_type)))
    }

    pub fn now_playing(state: &MediaState) -> Option<NowPlaying> {
        let session = current_session()?;
        let properties = session.TryGetMediaPropertiesAsync().and_then(|op| op.join()).ok()?;
        let title = properties.Title().map(|s| s.to_string()).unwrap_or_default();
        let artist = properties.Artist().map(|s| s.to_string()).unwrap_or_default();
        // Some apps leave an empty session behind after playback ends.
        if title.is_empty() && artist.is_empty() {
            return None;
        }

        let controls = session.GetPlaybackInfo().and_then(|info| info.Controls()).ok()?;
        let track_key = format!("{}\n{title}\n{artist}", app_id(&session).unwrap_or_default());
        let art = lock_recover(&state.art).resolve(&track_key, || read_art(&properties));

        Some(NowPlaying {
            playing: is_playing(&session),
            can_previous: controls.IsPreviousEnabled().unwrap_or(false),
            can_next: controls.IsNextEnabled().unwrap_or(false),
            can_play_pause: controls.IsPlayPauseToggleEnabled().unwrap_or(false),
            title,
            artist,
            art,
        })
    }

    pub fn control(action: MediaAction) {
        let Some(session) = current_session() else {
            return;
        };
        let result = match action {
            MediaAction::TogglePlayPause => session.TryTogglePlayPauseAsync(),
            MediaAction::Next => session.TrySkipNextAsync(),
            MediaAction::Previous => session.TrySkipPreviousAsync(),
        }
        .and_then(|op| op.join());
        if let Err(e) = result {
            eprintln!("media: {action:?} failed: {e}");
        }
    }

    fn sessions() -> windows::core::Result<Vec<Session>> {
        let manager = Manager::RequestAsync()?.join()?;
        Ok(manager.GetSessions()?.into_iter().collect())
    }

    fn app_id(session: &Session) -> Option<String> {
        session.SourceAppUserModelId().ok().map(|s| s.to_string())
    }

    fn is_playing(session: &Session) -> bool {
        session
            .GetPlaybackInfo()
            .and_then(|info| info.PlaybackStatus())
            .map(|status| status == Status::Playing)
            .unwrap_or(false)
    }

    pub fn pause_all_playing() -> Vec<String> {
        let all = match sessions() {
            Ok(s) => s,
            Err(e) => {
                eprintln!("media: couldn't list sessions: {e}");
                return Vec::new();
            }
        };
        let described: Vec<(Session, String, bool)> = all
            .into_iter()
            .filter_map(|s| app_id(&s).map(|id| (s.clone(), id, is_playing(&s))))
            .collect();
        let pairs: Vec<(String, bool)> = described.iter().map(|(_, id, p)| (id.clone(), *p)).collect();
        let wanted = sessions_to_pause(&pairs);

        let mut paused = Vec::new();
        for (session, id, _) in described {
            if wanted.contains(&id) {
                match session.TryPauseAsync().and_then(|op| op.join()) {
                    Ok(true) => paused.push(id),
                    Ok(false) => {}
                    Err(e) => eprintln!("media: couldn't pause {id}: {e}"),
                }
            }
        }
        paused
    }

    pub fn resume(ids: &[String]) {
        let all = match sessions() {
            Ok(s) => s,
            Err(e) => {
                eprintln!("media: couldn't list sessions: {e}");
                return;
            }
        };
        for session in all {
            if let Some(id) = app_id(&session) {
                if ids.contains(&id) {
                    if let Err(e) = session.TryPlayAsync().and_then(|op| op.join()) {
                        eprintln!("media: couldn't resume {id}: {e}");
                    }
                }
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    pub fn pause_all_playing() -> Vec<String> {
        Vec::new()
    }
    pub fn resume(_ids: &[String]) {}
    pub fn now_playing(_state: &super::MediaState) -> Option<super::NowPlaying> {
        None
    }
    pub fn control(_action: super::MediaAction) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_playing_sessions_are_paused() {
        let sessions = vec![
            ("Spotify.exe".to_string(), true),
            ("chrome.exe".to_string(), false),
            ("vlc.exe".to_string(), true),
        ];
        assert_eq!(sessions_to_pause(&sessions), vec!["Spotify.exe", "vlc.exe"]);
    }

    #[test]
    fn nothing_playing_pauses_nothing() {
        assert!(sessions_to_pause(&[]).is_empty());
        assert!(sessions_to_pause(&[("a".to_string(), false)]).is_empty());
    }

    #[test]
    fn only_plain_image_content_types_are_kept() {
        assert_eq!(mime_from_content_type("image/jpeg"), "image/jpeg");
        assert_eq!(mime_from_content_type("text/html"), "image/png");
        assert_eq!(mime_from_content_type("image/png;base64,x"), "image/png");
        assert_eq!(mime_from_content_type(""), "image/png");
    }

    #[test]
    fn actions_deserialize_from_the_names_the_ui_sends() {
        let parse = |name: &str| serde_json::from_str::<MediaAction>(&format!("\"{name}\"")).ok();
        assert_eq!(parse("togglePlayPause"), Some(MediaAction::TogglePlayPause));
        assert_eq!(parse("next"), Some(MediaAction::Next));
        assert_eq!(parse("previous"), Some(MediaAction::Previous));
        assert_eq!(parse("stop"), None);
    }

    #[test]
    fn art_settles_after_a_few_reads_and_resets_on_a_new_track() {
        let mut cache = ArtCache::default();
        assert_eq!(cache.resolve("a", || None), None);
        for n in 0..ART_SETTLE_READS {
            assert_eq!(cache.resolve("a", || Some(format!("art{n}"))), Some(format!("art{n}")));
        }
        let settled = Some(format!("art{}", ART_SETTLE_READS - 1));
        assert_eq!(cache.resolve("a", || panic!("settled art is not re-read")), settled);
        assert_eq!(cache.resolve("b", || None), None);
    }
}

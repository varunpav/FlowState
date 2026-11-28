//! Pauses whatever media is playing while a takeover is up, so the chime can
//! be heard, and resumes only what we paused when it's dismissed.
//!
//! Uses the Windows system media transport controls — the same sessions the
//! volume flyout lists (Spotify, Chrome/Edge tabs, VLC, ...). Entirely
//! best-effort: every failure is logged and swallowed, since this must never
//! block or break a takeover. Non-Windows builds are a no-op.

use crate::scheduler::lock_recover;
use std::sync::Mutex;

#[derive(Default)]
pub struct MediaState {
    /// `SourceAppUserModelId`s of the sessions WE paused — resume touches
    /// exactly these, so anything the user had already paused stays paused.
    paused_by_us: Mutex<Vec<String>>,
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
    use super::sessions_to_pause;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };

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
}

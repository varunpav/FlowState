//! Owns four independent countdown budgets, the 1-second tick loop, and the
//! takeover-queueing/promotion decision. This all runs as a native tokio
//! task, not a webview timer, specifically because a hidden/minimized
//! WebView2 window is Chromium and gets throttled (and can be fully frozen)
//! after being hidden for a while. A tokio interval on the app process's own
//! async runtime is unaffected by that and keeps ticking regardless of
//! whether the window is visible — which is also why the pause decision
//! happens HERE rather than being decided by TypeScript in response to an
//! IPC event: an event dispatched to a frozen renderer has the same
//! reliability problem the Rust-owned clock exists to avoid.
//!
//! Each reminder's countdown is a remaining-ms BUDGET, not an absolute
//! deadline: it only decrements while the user is active (idle_seconds <
//! pause_threshold), so stepping away pauses it exactly rather than letting
//! it run out unseen. A reminder can therefore only ever reach zero while
//! the user is present. The one exception is the Pomodoro break's budget
//! (`pause_when_idle: false`, set by TypeScript's `set_reminder_configs`
//! call whenever it flips the Pomodoro phase) — walking away from the desk
//! IS the break, so pausing it would mean it never ends until you sit back
//! down and then wait out the remainder.
//!
//! Each tick decrements by the real wall-clock delta since the previous
//! tick (not a fixed "-1000ms"), so an occasional delayed tick (e.g. tokio's
//! default catch-up behavior after a brief stall) can't cause a budget to
//! run down faster than real active time actually elapsed.
//!
//! Four reminders sharing one screen means takeovers can collide: every
//! reminder crossing zero is routed by its `alert_style` — `Notify` emits a
//! toast the same tick with no phase change, `Takeover` is pushed onto
//! `due_queue`. At most one promotion (`due_queue` -> `active`) happens per
//! tick, gated on `active.is_none()` — a takeover freezes ALL budgets
//! (including the Pomodoro break) while it's up, which is intentional: an
//! unacknowledged takeover halting the app for 40 minutes must not produce
//! four queued alerts. `hold_until_ms` is a short post-release cooldown so
//! dismissing one takeover doesn't instantly flash the next queued one in
//! the same frame — that reads as a bug even though it would be correct.

use crate::idle::idle_seconds;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, Runtime, UserAttentionType};
use tauri_plugin_notification::NotificationExt;

/// The guarded state at every production call site here is plain data with
/// no invariant a panic mid-update could leave unsoundly half-written — so
/// recovering the inner value on a poisoned lock is strictly better than
/// letting one transient panic in any thread permanently kill every future
/// command and the ticker itself (a poisoned std Mutex panics on every
/// subsequent `.lock()` forever, which is exactly the class of "wedged
/// forever, no recovery" failure this whole module exists to avoid).
pub fn lock_recover<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

const HOLD_MS: i64 = 3000;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReminderKind {
    Hydration,
    Pomodoro,
    EyeBreak,
    StandUp,
}

impl ReminderKind {
    /// Also doubles as Rust's takeover promotion priority (array iteration
    /// order below) — mirror `src/core/reminders.ts`'s REMINDER_KINDS order
    /// exactly.
    pub const ALL: [ReminderKind; 4] = [
        ReminderKind::Hydration,
        ReminderKind::Pomodoro,
        ReminderKind::EyeBreak,
        ReminderKind::StandUp,
    ];

    fn default_alert_style(self) -> AlertStyle {
        match self {
            ReminderKind::Hydration | ReminderKind::Pomodoro => AlertStyle::Takeover,
            ReminderKind::EyeBreak | ReminderKind::StandUp => AlertStyle::Notify,
        }
    }

    /// Secondary surface only (Windows toasts only work for installed apps,
    /// so this is a no-op under `tauri dev` — the in-app chime and the
    /// takeover overlay's per-kind copy, both TS-owned, are primary). Kept
    /// phase-agnostic for Pomodoro since Rust doesn't track which phase
    /// (focus/break) just ended — that's `core/pomodoro.ts`'s state.
    fn notification_body(self) -> &'static str {
        match self {
            ReminderKind::Hydration => "Time to hydrate",
            ReminderKind::Pomodoro => "Pomodoro phase complete",
            ReminderKind::EyeBreak => "Eye break — look 20 feet away for 20 seconds",
            ReminderKind::StandUp => "Time to stand up and stretch",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AlertStyle {
    Takeover,
    Notify,
}

/// Replaces v2.5's `global_pause: bool` — makes "paused, but why?"
/// representable instead of TypeScript having to separately track whether a
/// system-triggered pause should relabel the hero. `Manual` is the home
/// page's Pause button / the tray's "Pause / Resume all"; `System` is a
/// sleep/wake gap (`SLEEP_GAP_MS` below) or a restored budget at startup
/// (lib.rs's `.setup()`) — both cases where the app decided to freeze on
/// your behalf rather than you asking it to.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PauseReason {
    Manual,
    System,
}

#[derive(Clone, Copy, Debug)]
pub struct Reminder {
    pub kind: ReminderKind,
    /// None = not armed. Covers "disabled", "paused", and "just fired"
    /// alike — there is deliberately no separate `enabled` flag; enablement
    /// is TypeScript policy (an unarmed reminder and a disabled one look
    /// identical to Rust).
    pub remaining_ms: Option<i64>,
    pub alert_style: AlertStyle,
    pub pause_when_idle: bool,
    /// This one reminder is on hold (its own Pause button on the home page).
    /// Independent of the global `SchedulerInner.pause`; a fresh budget from
    /// `set_remaining` clears it.
    pub paused: bool,
}

impl Reminder {
    fn new(kind: ReminderKind) -> Self {
        Self {
            kind,
            remaining_ms: None,
            alert_style: kind.default_alert_style(),
            pause_when_idle: true,
            paused: false,
        }
    }
}

pub struct SchedulerInner {
    pub reminders: [Reminder; 4],
    pub pause_threshold_seconds: u64,
    /// Replaces v1's `Phase` enum — `Option<ReminderKind>` makes "active but
    /// which one?" unrepresentable as an invalid state.
    pub active: Option<ReminderKind>,
    pub due_queue: VecDeque<ReminderKind>,
    pub hold_until_ms: i64,
    pub last_tick_ms: i64,
    /// `None` = running. Freezes every budget regardless of activity, and
    /// also suppresses promotion so a takeover already sitting in
    /// `due_queue` doesn't seize the screen while the app claims to be
    /// paused. See `PauseReason` for what distinguishes the two variants.
    pub pause: Option<PauseReason>,
    /// Mirrors the Settings "Pause music during alerts" switch (pushed via
    /// `set_pause_media_during_takeover`) — see `media.rs`.
    pub pause_media_during_takeover: bool,
    /// The full-screen mode the user picked with the app's own button (via
    /// `set_app_fullscreen`). A takeover forces full screen; releasing it
    /// returns to this instead of always dropping back to a normal window.
    pub user_fullscreen: bool,
    /// Set while the window is shrunk to the mini player (see `mini.rs`),
    /// holding what to restore. A takeover keeps the card on top afterwards.
    pub mini_restore: Option<crate::mini::WindowGeometry>,
}

impl Default for SchedulerInner {
    fn default() -> Self {
        Self {
            reminders: ReminderKind::ALL.map(Reminder::new),
            // Mirrors src/core/idlePolicy.ts's INACTIVITY_THRESHOLD_SECONDS
            // until set_pause_threshold_seconds is called (main.ts does this
            // once at startup).
            pause_threshold_seconds: 30,
            active: None,
            due_queue: VecDeque::new(),
            hold_until_ms: 0,
            last_tick_ms: 0,
            pause: None,
            pause_media_during_takeover: true,
            user_fullscreen: false,
            mini_restore: None,
        }
    }
}

#[derive(Default)]
pub struct SchedulerState {
    pub inner: Mutex<SchedulerInner>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderSnapshot {
    pub kind: ReminderKind,
    pub remaining_ms: Option<i64>,
    pub paused: bool,
}

impl ReminderSnapshot {
    pub fn of(r: &Reminder) -> Self {
        Self {
            kind: r.kind,
            remaining_ms: r.remaining_ms,
            paused: r.paused,
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TickPayload {
    pub now_ms: i64,
    pub idle_seconds: u64,
    pub reminders: Vec<ReminderSnapshot>,
    pub active_kind: Option<ReminderKind>,
    pub pause: Option<PauseReason>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderDuePayload {
    pub kind: ReminderKind,
    pub alert_style: AlertStyle,
    pub due_at_ms: i64,
}

/// Mirrors `core/settings.ts`'s per-reminder `alertStyle` + the derived
/// `pauseWhenIdle` (true for everything except an in-progress Pomodoro
/// break). Pushed via `set_reminder_configs` — always all four at once, no
/// partial-update state — whenever settings are saved or the Pomodoro phase
/// flips.
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderConfigInput {
    pub kind: ReminderKind,
    pub alert_style: AlertStyle,
    pub pause_when_idle: bool,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderRemainingEntry {
    pub kind: ReminderKind,
    pub remaining_ms: Option<i64>,
}

/// Wall-clock epoch millis, deliberately not `Instant`/`performance.now()` —
/// both are QPC-based on Windows and advance through system suspend. Also
/// used to compute the real elapsed delta between ticks (see module docs).
///
/// Degrades to 0 rather than panicking if the system clock reads before the
/// Unix epoch (a dead CMOS battery, a bad manual clock set) — this runs once
/// a second from the ticker, so panicking here would crash the whole app on
/// a clock problem. Returning 0 makes `advance_tick`'s elapsed-time
/// calculation clamp to no decrement, which just stalls the countdown until
/// the clock is sane again — the correct conservative behavior.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

/// Pure so it's unit-testable without a tokio runtime or app handle. Mirrors
/// idlePolicy.ts's `isIdle`: idle at or beyond the threshold pauses.
pub fn is_paused(idle_seconds: u64, pause_threshold_seconds: u64) -> bool {
    idle_seconds >= pause_threshold_seconds
}

/// A minimized window still reports `is_visible() == true` on Windows even
/// though its WebView2 is frozen exactly like a hidden one — so both must
/// gate the same way. Pure so it's testable without a real window handle.
pub fn should_emit_tick(visible: bool, minimized: bool) -> bool {
    visible && !minimized
}

/// Mirrors `core/settings.ts`'s `parseIdlePause` bounds (`min: 5, max: 3600`)
/// exactly. TS already enforces this on every path that reaches the
/// `set_pause_threshold_seconds` command today, but Rust must not depend on
/// that holding forever — an unvalidated 0 here would make `is_paused`
/// always true, freezing every reminder permanently with no way back, which
/// is the exact class of bug this whole module exists to prevent.
pub const MIN_PAUSE_THRESHOLD_SECONDS: u64 = 5;
pub const MAX_PAUSE_THRESHOLD_SECONDS: u64 = 3600;

pub fn clamp_pause_threshold(seconds: u64) -> u64 {
    seconds.clamp(MIN_PAUSE_THRESHOLD_SECONDS, MAX_PAUSE_THRESHOLD_SECONDS)
}

/// Lower bound only, deliberately — `core/settings.ts`'s `intervalMs` has a
/// `min` but no `max`, so a legitimately long-configured interval must pass
/// through unchanged. Only guards against a non-positive value, which would
/// otherwise fire a reminder instantly (0) or leave it permanently unable to
/// ever reach zero (a negative that only grows more negative).
pub fn sanitize_remaining_ms(ms: Option<i64>) -> Option<i64> {
    ms.map(|v| v.max(1))
}

pub enum StepOutcome {
    Unchanged,
    Ticked(i64),
    Fired,
}

pub fn step_reminder(remaining_ms: Option<i64>, elapsed_ms: i64, running: bool) -> StepOutcome {
    match remaining_ms {
        None => StepOutcome::Unchanged,
        Some(_) if !running => StepOutcome::Unchanged,
        Some(r) => {
            let updated = r - elapsed_ms;
            if updated <= 0 {
                StepOutcome::Fired
            } else {
                StepOutcome::Ticked(updated)
            }
        }
    }
}

/// At most one promotion per tick, and only once the post-release cooldown
/// has elapsed.
pub fn may_promote(active: Option<ReminderKind>, queue_len: usize, now_ms: i64, hold_until_ms: i64) -> bool {
    active.is_none() && queue_len > 0 && now_ms >= hold_until_ms
}

/// Shared by the `set_remaining_ms` command and the tray's Snooze/Pause menu
/// items. Deliberately doesn't touch `active`: the decrement loop below is
/// gated on `active.is_none()`, so writing a budget for a reminder while a
/// (possibly different) takeover is active is harmless — it sits inert
/// until release, which is exactly the pre-arm invariant requirement 10
/// depends on.
pub fn set_remaining(state: &SchedulerState, kind: ReminderKind, ms: Option<i64>) {
    let ms = sanitize_remaining_ms(ms);
    let mut guard = lock_recover(&state.inner);
    if let Some(r) = guard.reminders.iter_mut().find(|r| r.kind == kind) {
        r.remaining_ms = ms;
        r.paused = false;
    }
    guard.last_tick_ms = now_ms();
}

/// Holds (or releases) one reminder's countdown without touching the others.
pub fn set_reminder_paused(state: &SchedulerState, kind: ReminderKind, paused: bool) {
    let mut guard = lock_recover(&state.inner);
    if let Some(r) = guard.reminders.iter_mut().find(|r| r.kind == kind) {
        r.paused = paused;
    }
}

/// Doesn't touch `last_tick_ms` — the ticker updates it unconditionally on
/// every tick regardless of pause state, so there's no stale-elapsed gap to
/// guard against here the way `set_remaining` guards one for a fresh budget.
pub fn set_pause(state: &SchedulerState, reason: Option<PauseReason>) {
    let mut guard = lock_recover(&state.inner);
    guard.pause = reason;
}

pub fn set_reminder_configs(state: &SchedulerState, configs: &[ReminderConfigInput]) {
    let mut guard = lock_recover(&state.inner);
    for cfg in configs {
        if let Some(r) = guard.reminders.iter_mut().find(|r| r.kind == cfg.kind) {
            r.alert_style = cfg.alert_style;
            r.pause_when_idle = cfg.pause_when_idle;
        }
    }
}

pub fn remaining_entries(state: &SchedulerState) -> Vec<ReminderRemainingEntry> {
    let guard = lock_recover(&state.inner);
    guard
        .reminders
        .iter()
        .map(|r| ReminderRemainingEntry {
            kind: r.kind,
            remaining_ms: r.remaining_ms,
        })
        .collect()
}

pub struct TickResult {
    pub due_now: Vec<(ReminderKind, AlertStyle)>,
    pub promoted: Option<ReminderKind>,
}

/// Any tick-to-tick gap at or above this is treated as a sleep/suspend, not
/// a real elapsed interval — tokio's default `MissedTickBehavior::Burst`
/// fires a rapid catch-up volley after a resume, but only the first of
/// those carries the large wall-clock delta (subsequent ones see ~0), so
/// catching it once here is sufficient. Set far above a 1s tick plus any
/// plausible stall (a debug breakpoint, a loaded machine) — a false
/// positive here just costs a spurious pause the user clicks Resume on; a
/// false negative fires a volley of alerts for breaks "missed" while
/// asleep, which is the actual bug this exists to prevent.
const SLEEP_GAP_MS: i64 = 120_000;

/// The pure core of a tick: decrement every armed, running reminder, queue
/// anything that fired, and promote at most one queued takeover. Kept
/// independent of `AppHandle` so it's directly unit-testable — `tick()`
/// below is a thin wrapper that holds the lock only for this call, then
/// does all window/notification/emit work after dropping the guard.
pub fn advance_tick(inner: &mut SchedulerInner, now: i64, idle: u64) -> TickResult {
    let raw_elapsed = (now - inner.last_tick_ms).max(0);
    inner.last_tick_ms = now;

    // A cold boot (last_tick_ms starts at 0) or a real sleep both produce a
    // huge raw_elapsed — clamping to 0 either way means neither can ever be
    // applied as real decrement time. Only PAUSE on it when something is
    // actually armed (an idle app waking from a cold boot has nothing to
    // pause) and only when not already paused (a manual pause must survive
    // a sleep as Manual, not get silently downgraded to System).
    let slept = raw_elapsed >= SLEEP_GAP_MS;
    if slept && inner.pause.is_none() && inner.reminders.iter().any(|r| r.remaining_ms.is_some()) {
        inner.pause = Some(PauseReason::System);
    }
    let elapsed = if slept { 0 } else { raw_elapsed };

    let mut due_now: Vec<(ReminderKind, AlertStyle)> = Vec::new();

    if inner.active.is_none() && inner.pause.is_none() {
        for i in 0..inner.reminders.len() {
            let r = inner.reminders[i];
            let paused_for_idle = r.pause_when_idle && is_paused(idle, inner.pause_threshold_seconds);
            let running = !r.paused && !paused_for_idle;
            match step_reminder(r.remaining_ms, elapsed, running) {
                StepOutcome::Unchanged => {}
                StepOutcome::Ticked(v) => inner.reminders[i].remaining_ms = Some(v),
                StepOutcome::Fired => {
                    inner.reminders[i].remaining_ms = None;
                    due_now.push((r.kind, r.alert_style));
                }
            }
        }
    }

    for (kind, style) in &due_now {
        if *style == AlertStyle::Takeover {
            inner.due_queue.push_back(*kind);
        }
    }

    let mut promoted: Option<ReminderKind> = None;
    if inner.pause.is_none() && may_promote(inner.active, inner.due_queue.len(), now, inner.hold_until_ms) {
        if let Some(k) = inner.due_queue.pop_front() {
            inner.active = Some(k);
            promoted = Some(k);
        }
    }

    TickResult { due_now, promoted }
}

pub fn spawn_ticker<R: Runtime>(app: AppHandle<R>) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(1));
        // Default Burst behavior replays one tick per elapsed second after a
        // stall — a lid-close overnight would otherwise queue tens of
        // thousands of `tick` emits into the (possibly now-visible) webview
        // in a tight loop, each costing real render time and making the UI
        // look hung for minutes while it drains. Delay collapses that into a
        // single tick carrying the full elapsed delta (advance_tick's
        // sleep-gap clamp still sees it) and resumes at 1Hz from there.
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            interval.tick().await;
            tick(&app);
        }
    });
}

/// (visible, minimized) — kept as a pair rather than pre-combined so the
/// combining logic itself stays in the pure, tested `should_emit_tick`.
fn window_visibility<R: Runtime>(app: &AppHandle<R>) -> (bool, bool) {
    match app.get_webview_window("main") {
        Some(w) => (w.is_visible().unwrap_or(false), w.is_minimized().unwrap_or(false)),
        None => (false, false),
    }
}

fn tick_payload(reminders: &[Reminder; 4], active: Option<ReminderKind>, pause: Option<PauseReason>, now: i64, idle: u64) -> TickPayload {
    TickPayload {
        now_ms: now,
        idle_seconds: idle,
        reminders: reminders
            .iter()
            .map(ReminderSnapshot::of)
            .collect(),
        active_kind: active,
        pause,
    }
}

/// Repaints the frontend from current state without advancing anything —
/// called right after the window becomes visible again (tray restore, a
/// promoted takeover) so it shows the live countdown immediately instead of
/// waiting up to 1s for the next real tick, since ticks themselves are now
/// gated on visibility (see `should_emit_tick`).
pub fn emit_state<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<SchedulerState>();
    let now = now_ms();
    let idle = idle_seconds();
    let (reminders, active, pause) = {
        let guard = lock_recover(&state.inner);
        (guard.reminders, guard.active, guard.pause)
    };
    let _ = app.emit("tick", tick_payload(&reminders, active, pause, now, idle));
}

fn tick<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<SchedulerState>();
    let now = now_ms();
    let idle = idle_seconds();

    let (reminders_snapshot, active, pause, result) = {
        let mut guard = lock_recover(&state.inner);
        let result = advance_tick(&mut guard, now, idle);
        (guard.reminders, guard.active, guard.pause, result)
    }; // guard dropped here — window/notification calls below must never happen while holding the lock

    // A hidden/minimized WebView2 gets throttled or fully frozen (see this
    // module's docstring) — posting an event into it every second regardless
    // burns CPU forever for nothing ever rendered, and is exactly what
    // produced the multi-day-idle wedge this gate exists to prevent.
    // Notifications/takeovers below stay unconditional; only the render
    // event is skipped.
    let (visible, minimized) = window_visibility(app);
    if should_emit_tick(visible, minimized) {
        let _ = app.emit("tick", tick_payload(&reminders_snapshot, active, pause, now, idle));
    }

    for (kind, style) in &result.due_now {
        if *style == AlertStyle::Notify {
            let _ = app
                .notification()
                .builder()
                .title("Flow State")
                .body(kind.notification_body())
                .show();
            let _ = app.emit(
                "reminder-due",
                ReminderDuePayload {
                    kind: *kind,
                    alert_style: *style,
                    due_at_ms: now,
                },
            );
        }
    }

    if let Some(kind) = result.promoted {
        // Runs to completion before reminder-due is emitted below, so a
        // confirm/snooze click — only possible after the frontend receives
        // that event — can never race the window not being
        // fullscreen/on-top yet.
        perform_takeover(app);
        let _ = app
            .notification()
            .builder()
            .title("Flow State")
            .body(kind.notification_body())
            .show();
        let _ = app.emit(
            "reminder-due",
            ReminderDuePayload {
                kind,
                alert_style: AlertStyle::Takeover,
                due_at_ms: now,
            },
        );
    }
}

fn perform_takeover<R: Runtime>(app: &AppHandle<R>) {
    // First, so the audio is already silent by the time the frontend (which
    // only hears about this via the reminder-due emitted after we return)
    // starts the chime.
    let pause_media = lock_recover(&app.state::<SchedulerState>().inner).pause_media_during_takeover;
    if pause_media {
        crate::media::pause_playing(&app.state::<crate::media::MediaState>());
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_always_on_top(true);
        let _ = window.set_fullscreen(true);
        let _ = window.set_focus();
        let _ = window.request_user_attention(Some(UserAttentionType::Critical));
    }
    // The window may have just gone from hidden/minimized (tick emit gated
    // off) to visible — repaint immediately rather than waiting up to 1s for
    // the next real tick, or the takeover would briefly show a stale countdown.
    emit_state(app);
}

/// Shared by both confirm and snooze — the window-restore mechanics are
/// identical either way; they only differ in what budget TS sets afterward.
/// Idempotent: a no-op unless a takeover is actually active.
pub fn release_takeover<R: Runtime>(app: &AppHandle<R>, state: &SchedulerState) {
    let (user_fullscreen, mini) = {
        let mut guard = lock_recover(&state.inner);
        if guard.active.is_none() {
            return;
        }
        guard.active = None;
        guard.hold_until_ms = now_ms() + HOLD_MS;
        (guard.user_fullscreen, guard.mini_restore.is_some())
    };
    // Unconditional: a no-op unless we actually paused something, and still
    // correct if the setting was switched off mid-takeover.
    crate::media::resume_paused(&app.state::<crate::media::MediaState>());
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.request_user_attention(None);
        let _ = window.set_fullscreen(user_fullscreen);
        // The mini player lives on top; a normal window doesn't.
        let _ = window.set_always_on_top(mini);
        // Deliberately no hide() — confirm/snooze should leave the window
        // exactly where it was (a normal window), not banish it to the
        // tray. hide() is reserved for the close-to-tray behavior in
        // lib.rs's window CloseRequested handler.
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inner_with(mutate: impl FnOnce(&mut SchedulerInner)) -> SchedulerInner {
        let mut inner = SchedulerInner::default();
        mutate(&mut inner);
        inner
    }

    fn reminder_mut(inner: &mut SchedulerInner, kind: ReminderKind) -> &mut Reminder {
        inner.reminders.iter_mut().find(|r| r.kind == kind).unwrap()
    }

    #[test]
    fn does_not_pause_below_the_threshold() {
        assert!(!is_paused(4, 5));
    }

    #[test]
    fn pauses_at_exactly_the_threshold() {
        assert!(is_paused(5, 5));
    }

    #[test]
    fn set_remaining_writes_through_to_the_matching_kind_only() {
        let state = SchedulerState::default();
        set_remaining(&state, ReminderKind::Hydration, Some(5_000));
        let guard = state.inner.lock().unwrap();
        assert_eq!(
            guard.reminders.iter().find(|r| r.kind == ReminderKind::Hydration).unwrap().remaining_ms,
            Some(5_000)
        );
        assert_eq!(
            guard.reminders.iter().find(|r| r.kind == ReminderKind::Pomodoro).unwrap().remaining_ms,
            None
        );
    }

    #[test]
    fn a_paused_reminder_holds_while_the_others_count_down() {
        let mut inner = inner_with(|inner| {
            reminder_mut(inner, ReminderKind::Hydration).remaining_ms = Some(10_000);
            let eye = reminder_mut(inner, ReminderKind::EyeBreak);
            eye.remaining_ms = Some(10_000);
            eye.paused = true;
            inner.last_tick_ms = 0;
        });
        advance_tick(&mut inner, 1_000, 0);
        assert_eq!(reminder_mut(&mut inner, ReminderKind::Hydration).remaining_ms, Some(9_000));
        assert_eq!(reminder_mut(&mut inner, ReminderKind::EyeBreak).remaining_ms, Some(10_000));
    }

    #[test]
    fn a_fresh_budget_clears_a_reminders_pause() {
        let state = SchedulerState::default();
        set_reminder_paused(&state, ReminderKind::StandUp, true);
        assert!(state.inner.lock().unwrap().reminders.iter().any(|r| r.paused));
        set_remaining(&state, ReminderKind::StandUp, Some(5_000));
        assert!(!state.inner.lock().unwrap().reminders.iter().any(|r| r.paused));
    }

    #[test]
    fn set_reminder_configs_updates_alert_style_and_pause_when_idle() {
        let state = SchedulerState::default();
        set_reminder_configs(
            &state,
            &[ReminderConfigInput {
                kind: ReminderKind::Pomodoro,
                alert_style: AlertStyle::Notify,
                pause_when_idle: false,
            }],
        );
        let guard = state.inner.lock().unwrap();
        let pomodoro = guard.reminders.iter().find(|r| r.kind == ReminderKind::Pomodoro).unwrap();
        assert_eq!(pomodoro.alert_style, AlertStyle::Notify);
        assert!(!pomodoro.pause_when_idle);
    }

    #[test]
    fn advance_tick_decrements_an_armed_running_reminder_by_elapsed_time() {
        let mut inner = inner_with(|inner| {
            reminder_mut(inner, ReminderKind::Hydration).remaining_ms = Some(10_000);
            inner.last_tick_ms = 0;
        });
        advance_tick(&mut inner, 1_000, 0);
        assert_eq!(reminder_mut(&mut inner, ReminderKind::Hydration).remaining_ms, Some(9_000));
    }

    #[test]
    fn advance_tick_leaves_a_paused_idle_reminder_untouched() {
        let mut inner = inner_with(|inner| {
            reminder_mut(inner, ReminderKind::Hydration).remaining_ms = Some(10_000);
            inner.last_tick_ms = 0;
            inner.pause_threshold_seconds = 5;
        });
        advance_tick(&mut inner, 1_000, 10); // idle 10s >= threshold 5s
        assert_eq!(reminder_mut(&mut inner, ReminderKind::Hydration).remaining_ms, Some(10_000));
    }

    #[test]
    fn advance_tick_does_not_pause_a_reminder_with_pause_when_idle_false() {
        // The Pomodoro-break case: idle beyond threshold, but the budget
        // still counts down because pause_when_idle is false.
        let mut inner = inner_with(|inner| {
            let r = reminder_mut(inner, ReminderKind::Pomodoro);
            r.remaining_ms = Some(10_000);
            r.pause_when_idle = false;
            inner.last_tick_ms = 0;
            inner.pause_threshold_seconds = 5;
        });
        advance_tick(&mut inner, 1_000, 10);
        assert_eq!(reminder_mut(&mut inner, ReminderKind::Pomodoro).remaining_ms, Some(9_000));
    }

    #[test]
    fn advance_tick_fires_a_reminder_that_crosses_zero_and_clears_its_budget() {
        let mut inner = inner_with(|inner| {
            reminder_mut(inner, ReminderKind::EyeBreak).remaining_ms = Some(500);
            inner.last_tick_ms = 0;
        });
        let result = advance_tick(&mut inner, 1_000, 0);
        assert_eq!(reminder_mut(&mut inner, ReminderKind::EyeBreak).remaining_ms, None);
        assert!(result.due_now.iter().any(|(k, _)| *k == ReminderKind::EyeBreak));
    }

    #[test]
    fn two_takeovers_firing_in_one_tick_promotes_one_and_queues_the_other() {
        let mut inner = inner_with(|inner| {
            reminder_mut(inner, ReminderKind::Hydration).remaining_ms = Some(1);
            reminder_mut(inner, ReminderKind::Pomodoro).remaining_ms = Some(1);
            inner.last_tick_ms = 0;
        });
        let result = advance_tick(&mut inner, 1_000, 0);

        assert_eq!(result.promoted, Some(ReminderKind::Hydration)); // priority order: Hydration before Pomodoro
        assert_eq!(inner.active, Some(ReminderKind::Hydration));
        assert_eq!(inner.due_queue.len(), 1);
        assert_eq!(inner.due_queue.front(), Some(&ReminderKind::Pomodoro));
    }

    #[test]
    fn a_notify_style_fire_never_sets_active() {
        let mut inner = inner_with(|inner| {
            reminder_mut(inner, ReminderKind::EyeBreak).remaining_ms = Some(1);
            inner.last_tick_ms = 0;
        });
        let result = advance_tick(&mut inner, 1_000, 0);

        assert!(inner.active.is_none());
        assert!(result.promoted.is_none());
        assert!(result.due_now.iter().any(|(k, s)| *k == ReminderKind::EyeBreak && *s == AlertStyle::Notify));
    }

    #[test]
    fn a_budget_written_while_active_survives_untouched_and_counts_after_release() {
        // The pre-arm invariant (requirement 10): TS writes the next budget
        // BEFORE the takeover releases, so the IPC round-trip isn't on the
        // confirm-click's critical path.
        let mut inner = inner_with(|inner| {
            inner.active = Some(ReminderKind::Hydration);
            reminder_mut(inner, ReminderKind::Hydration).remaining_ms = Some(5_000); // pre-armed mid-takeover
            inner.last_tick_ms = 0;
        });

        advance_tick(&mut inner, 1_000, 0); // still active — decrement loop must be fully gated off
        assert_eq!(reminder_mut(&mut inner, ReminderKind::Hydration).remaining_ms, Some(5_000));

        inner.active = None; // simulates release_takeover
        advance_tick(&mut inner, 2_000, 0);
        assert_eq!(reminder_mut(&mut inner, ReminderKind::Hydration).remaining_ms, Some(4_000));
    }

    #[test]
    fn pause_freezes_an_otherwise_running_reminder() {
        let mut inner = inner_with(|inner| {
            reminder_mut(inner, ReminderKind::Hydration).remaining_ms = Some(10_000);
            inner.pause = Some(PauseReason::Manual);
            inner.last_tick_ms = 0;
        });
        advance_tick(&mut inner, 1_000, 0);
        assert_eq!(reminder_mut(&mut inner, ReminderKind::Hydration).remaining_ms, Some(10_000));
    }

    #[test]
    fn pause_blocks_promotion_of_an_already_queued_takeover() {
        let mut inner = inner_with(|inner| {
            inner.due_queue.push_back(ReminderKind::StandUp);
            inner.pause = Some(PauseReason::Manual);
            inner.last_tick_ms = 0;
        });
        let result = advance_tick(&mut inner, 1_000, 0);
        assert!(result.promoted.is_none());
        assert!(inner.active.is_none());
        assert_eq!(inner.due_queue.len(), 1); // still queued, not dropped
    }

    #[test]
    fn unpausing_resumes_decrementing_from_the_exact_frozen_value() {
        let mut inner = inner_with(|inner| {
            reminder_mut(inner, ReminderKind::Hydration).remaining_ms = Some(10_000);
            inner.pause = Some(PauseReason::Manual);
            inner.last_tick_ms = 0;
        });
        advance_tick(&mut inner, 5_000, 0); // frozen for a while
        assert_eq!(reminder_mut(&mut inner, ReminderKind::Hydration).remaining_ms, Some(10_000));

        inner.pause = None;
        advance_tick(&mut inner, 6_000, 0); // 1s of real decrement after resume
        assert_eq!(reminder_mut(&mut inner, ReminderKind::Hydration).remaining_ms, Some(9_000));
    }

    #[test]
    fn promotion_waits_for_the_hold_until_cooldown() {
        let mut inner = inner_with(|inner| {
            inner.due_queue.push_back(ReminderKind::StandUp);
            inner.hold_until_ms = 5_000;
            inner.last_tick_ms = 0;
        });
        let too_soon = advance_tick(&mut inner, 4_000, 0);
        assert!(too_soon.promoted.is_none());

        let after_cooldown = advance_tick(&mut inner, 5_000, 0);
        assert_eq!(after_cooldown.promoted, Some(ReminderKind::StandUp));
    }

    #[test]
    fn a_sleep_gap_pauses_the_scheduler_instead_of_firing_everything() {
        let mut inner = inner_with(|inner| {
            reminder_mut(inner, ReminderKind::Hydration).remaining_ms = Some(10_000);
            inner.last_tick_ms = 0;
        });
        // A 6-hour gap — without the clamp this would fire every armed
        // reminder in one tick.
        let result = advance_tick(&mut inner, 6 * 60 * 60 * 1_000, 0);
        assert_eq!(inner.pause, Some(PauseReason::System));
        assert_eq!(reminder_mut(&mut inner, ReminderKind::Hydration).remaining_ms, Some(10_000));
        assert!(result.due_now.is_empty());
    }

    #[test]
    fn a_sleep_gap_with_nothing_armed_does_not_pause_an_idle_app() {
        let mut inner = inner_with(|inner| {
            inner.last_tick_ms = 0; // nothing armed — mirrors a cold boot's last_tick_ms: 0 default
        });
        advance_tick(&mut inner, 6 * 60 * 60 * 1_000, 0);
        assert_eq!(inner.pause, None);
    }

    #[test]
    fn a_sleep_gap_does_not_downgrade_an_existing_manual_pause() {
        let mut inner = inner_with(|inner| {
            reminder_mut(inner, ReminderKind::Hydration).remaining_ms = Some(10_000);
            inner.pause = Some(PauseReason::Manual);
            inner.last_tick_ms = 0;
        });
        advance_tick(&mut inner, 6 * 60 * 60 * 1_000, 0);
        assert_eq!(inner.pause, Some(PauseReason::Manual));
    }

    #[test]
    fn should_emit_tick_only_when_truly_visible() {
        assert!(should_emit_tick(true, false));
        assert!(!should_emit_tick(false, false)); // hidden (tray)
        assert!(!should_emit_tick(true, true)); // minimized — Windows still reports "visible"
        assert!(!should_emit_tick(false, true));
    }

    #[test]
    fn a_catch_up_volley_after_a_long_stall_applies_no_decrement_across_repeated_advances() {
        // Simulates MissedTickBehavior::Delay's single carried-delta tick
        // (unlike Burst, which would call advance_tick once per elapsed
        // second) — but even if several calls landed in a tight loop, none
        // beyond the first sleep-detecting one should decrement anything,
        // since the scheduler is paused immediately.
        let mut inner = inner_with(|inner| {
            reminder_mut(inner, ReminderKind::Hydration).remaining_ms = Some(10_000);
            inner.last_tick_ms = 0;
        });
        let first = advance_tick(&mut inner, 6 * 60 * 60 * 1_000, 0);
        assert_eq!(inner.pause, Some(PauseReason::System));
        assert!(first.due_now.is_empty());

        // A few more ticks landing right after, still within the same
        // second in real terms — pause holds them off entirely.
        for i in 1..=3 {
            let t = advance_tick(&mut inner, 6 * 60 * 60 * 1_000 + i, 0);
            assert!(t.due_now.is_empty());
        }
        assert_eq!(reminder_mut(&mut inner, ReminderKind::Hydration).remaining_ms, Some(10_000));
    }

    #[test]
    fn a_gap_just_under_the_sleep_threshold_decrements_normally() {
        let mut inner = inner_with(|inner| {
            reminder_mut(inner, ReminderKind::Hydration).remaining_ms = Some(200_000);
            inner.last_tick_ms = 0;
        });
        advance_tick(&mut inner, SLEEP_GAP_MS - 1, 0);
        assert_eq!(inner.pause, None);
        assert_eq!(
            reminder_mut(&mut inner, ReminderKind::Hydration).remaining_ms,
            Some(200_000 - (SLEEP_GAP_MS - 1))
        );
    }

    #[test]
    fn clamp_pause_threshold_enforces_core_settings_ts_bounds() {
        // Mirrors core/settings.ts's parseIdlePause: min 5, max 3600.
        assert_eq!(clamp_pause_threshold(0), MIN_PAUSE_THRESHOLD_SECONDS);
        assert_eq!(clamp_pause_threshold(4), MIN_PAUSE_THRESHOLD_SECONDS);
        assert_eq!(clamp_pause_threshold(5), 5);
        assert_eq!(clamp_pause_threshold(30), 30);
        assert_eq!(clamp_pause_threshold(3600), 3600);
        assert_eq!(clamp_pause_threshold(u64::MAX), MAX_PAUSE_THRESHOLD_SECONDS);
    }

    #[test]
    fn sanitize_remaining_ms_floors_non_positive_values_and_passes_none_through() {
        assert_eq!(sanitize_remaining_ms(None), None);
        assert_eq!(sanitize_remaining_ms(Some(0)), Some(1));
        assert_eq!(sanitize_remaining_ms(Some(-5_000)), Some(1));
        // A long but legitimately-configured interval (intervalMs has a min
        // but deliberately no max in core/settings.ts) must pass through
        // completely unchanged — this is a lower-bound guard only.
        let eight_hours_ms = 8 * 60 * 60 * 1_000;
        assert_eq!(sanitize_remaining_ms(Some(eight_hours_ms)), Some(eight_hours_ms));
    }

    #[test]
    fn lock_recover_returns_the_intact_guard_after_a_panic_poisons_the_mutex() {
        use std::sync::Arc;

        let m = Arc::new(Mutex::new(42));
        let poisoner = Arc::clone(&m);
        // Deliberately panic while holding the lock, on another thread, so
        // the standard library marks the mutex poisoned.
        let result = std::thread::spawn(move || {
            let _guard = poisoner.lock().unwrap();
            panic!("simulated panic while holding the lock");
        })
        .join();
        assert!(result.is_err(), "the spawned thread should have panicked");
        assert!(m.is_poisoned());

        // A plain .lock().unwrap() would itself panic here — lock_recover
        // must not, and the data written before the panic must still be there.
        let guard = lock_recover(&m);
        assert_eq!(*guard, 42);
    }
}

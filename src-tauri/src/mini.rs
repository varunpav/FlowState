//! The mini player: the main window shrunk to a small, frameless,
//! always-on-top card in the bottom-right corner of the current monitor.

use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow};

use crate::scheduler::{lock_recover, SchedulerState};

/// Card size and its gap from the work area's edges, in logical pixels.
const WIDTH: f64 = 340.0;
const HEIGHT: f64 = 104.0;
const MARGIN: f64 = 16.0;

/// Where the normal window was, so leaving the mini player puts it back.
#[derive(Debug, Clone, Copy)]
pub struct WindowGeometry {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    maximized: bool,
}

/// Top-left corner that puts a `window`-sized card `margin` in from the
/// bottom-right of the work area.
fn corner_position(
    area_position: PhysicalPosition<i32>,
    area_size: PhysicalSize<u32>,
    window: PhysicalSize<u32>,
    margin: i32,
) -> PhysicalPosition<i32> {
    PhysicalPosition::new(
        area_position.x + area_size.width as i32 - window.width as i32 - margin,
        area_position.y + area_size.height as i32 - window.height as i32 - margin,
    )
}

pub fn set_mini_player<R: Runtime>(app: &AppHandle<R>, state: &SchedulerState, enabled: bool) -> Result<(), String> {
    let (takeover_up, restore) = {
        let guard = lock_recover(&state.inner);
        (guard.active.is_some(), guard.mini_restore)
    };
    // A takeover owns the window until it's dismissed.
    if takeover_up {
        return Err("an alert is showing".into());
    }
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    // The lock is never held across window calls: they hop to the UI thread.
    match (enabled, restore) {
        (true, None) => {
            let geometry = shrink(&window).map_err(|e| e.to_string())?;
            let mut guard = lock_recover(&state.inner);
            guard.mini_restore = Some(geometry);
            guard.user_fullscreen = false;
        }
        (false, Some(geometry)) => {
            expand(&window, geometry).map_err(|e| e.to_string())?;
            lock_recover(&state.inner).mini_restore = None;
        }
        // Already in the asked-for mode.
        _ => {}
    }
    Ok(())
}

fn shrink<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<WindowGeometry> {
    window.set_fullscreen(false)?;
    let maximized = window.is_maximized()?;
    if maximized {
        window.unmaximize()?;
    }
    let geometry = WindowGeometry {
        position: window.outer_position()?,
        size: window.inner_size()?,
        maximized,
    };
    window.set_decorations(false)?;
    window.set_resizable(false)?;
    window.set_size(LogicalSize::new(WIDTH, HEIGHT))?;
    if let Some(monitor) = window.current_monitor()? {
        let area = monitor.work_area();
        let margin = (MARGIN * monitor.scale_factor()).round() as i32;
        let position = corner_position(area.position, area.size, window.outer_size()?, margin);
        window.set_position(position)?;
    }
    window.set_always_on_top(true)?;
    Ok(geometry)
}

fn expand<R: Runtime>(window: &WebviewWindow<R>, geometry: WindowGeometry) -> tauri::Result<()> {
    window.set_always_on_top(false)?;
    window.set_decorations(true)?;
    window.set_resizable(true)?;
    window.set_size(geometry.size)?;
    window.set_position(geometry.position)?;
    if geometry.maximized {
        window.maximize()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_card_sits_a_margin_in_from_the_bottom_right_of_the_work_area() {
        let position = corner_position(
            PhysicalPosition::new(0, 0),
            PhysicalSize::new(1920, 1032),
            PhysicalSize::new(340, 104),
            16,
        );
        assert_eq!(position, PhysicalPosition::new(1564, 912));
    }

    #[test]
    fn a_monitor_left_of_the_primary_keeps_its_offset() {
        let position = corner_position(
            PhysicalPosition::new(-1280, 100),
            PhysicalSize::new(1280, 680),
            PhysicalSize::new(340, 104),
            16,
        );
        assert_eq!(position, PhysicalPosition::new(-356, 660));
    }
}

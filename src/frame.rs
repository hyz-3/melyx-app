//! Moldura da janela: tira a barra de título do Windows (mantendo sombra, cantos
//! arredondados, encaixe e redimensionamento) e cuida da abertura, em que a
//! mesma janela nasce pequena e cresce até o tamanho do app.

use std::{
    mem::{size_of, zeroed},
    ptr::null_mut,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering::Relaxed},
    },
    time::{Duration, Instant},
};

use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
    Graphics::{
        Dwm::DwmFlush,
        Gdi::{ClientToScreen, GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromPoint},
    },
    UI::{
        HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
        Shell::{DefSubclassProc, SetWindowSubclass},
        WindowsAndMessaging::{
            GW_CHILD, GW_HWNDLAST, GetClientRect, GetCursorPos, GetWindow, GetWindowPlacement, GetWindowRect, HTCLIENT, IsIconic,
            IsZoomed, MINMAXINFO, NCCALCSIZE_PARAMS, SC_MAXIMIZE, SM_CXPADDEDBORDER,
            SM_CYSIZEFRAME, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
            SWP_NOZORDER, SetWindowPlacement, SetWindowPos, WINDOWPLACEMENT, WM_GETMINMAXINFO,
            WM_NCCALCSIZE, WM_NCHITTEST, WM_SYSCOMMAND,
        },
    },
};

/// Tamanhos da área útil, em pixels lógicos.
const SMALL: (f64, f64) = (400.0, 280.0);
const FULL: (f64, f64) = (1240.0, 830.0);
/// Menor tamanho da janela do app, com a moldura.
const LEAST: (f64, f64) = (836.0, 600.0);
const GROW: Duration = Duration::from_millis(1250);

/// Enquanto a abertura está na tela, a janela não é redimensionada à mão.
static OPENING: AtomicBool = AtomicBool::new(false);

unsafe extern "system" fn frame(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    unsafe {
        let opening = OPENING.load(Relaxed);
        match msg {
            WM_NCHITTEST if opening => return HTCLIENT as LRESULT,
            WM_SYSCOMMAND if opening && (wparam & 0xfff0) as u32 == SC_MAXIMIZE => return 0,
            WM_GETMINMAXINFO => {
                let result = DefSubclassProc(hwnd, msg, wparam, lparam);
                if !opening {
                    let info = lparam as *mut MINMAXINFO;
                    let scale = scale(hwnd);
                    (*info).ptMinTrackSize = POINT { x: px(LEAST.0, scale), y: px(LEAST.1, scale) };
                }
                return result;
            }
            WM_NCCALCSIZE if wparam != 0 => {}
            _ => return DefSubclassProc(hwnd, msg, wparam, lparam),
        }
        let params = lparam as *mut NCCALCSIZE_PARAMS;
        let whole = (*params).rgrc[0];
        let top = whole.top;
        let result = DefSubclassProc(hwnd, msg, wparam, lparam);
        // Maximizada, a janela passa da tela na largura da borda; em tela cheia, não.
        let hidden = if IsZoomed(hwnd) != 0 && !fills_monitor(&whole) {
            let dpi = GetDpiForWindow(hwnd);
            GetSystemMetricsForDpi(SM_CYSIZEFRAME, dpi)
                + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi)
        } else {
            0
        };
        (*params).rgrc[0].top = top + hidden;
        result
    }
}

pub fn remove_title_bar(hwnd: HWND) {
    const KEEP: u32 = SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE;
    unsafe {
        SetWindowSubclass(hwnd, Some(frame), 1, 0);
        SetWindowPos(hwnd, null_mut(), 0, 0, 0, 0, SWP_FRAMECHANGED | KEEP);
    }
}

fn scale(hwnd: HWND) -> f64 {
    unsafe { GetDpiForWindow(hwnd) as f64 / 96.0 }
}
fn px(n: f64, scale: f64) -> i32 {
    (n * scale).round() as i32
}
fn outer(hwnd: HWND) -> RECT {
    unsafe {
        let mut r = zeroed();
        GetWindowRect(hwnd, &mut r);
        r
    }
}
fn client(hwnd: HWND) -> (POINT, i32, i32) {
    unsafe {
        let mut r: RECT = zeroed();
        GetClientRect(hwnd, &mut r);
        let mut at = POINT { x: 0, y: 0 };
        ClientToScreen(hwnd, &mut at);
        (at, r.right, r.bottom)
    }
}
/// A área livre e a área inteira do monitor.
fn monitor(at: POINT) -> (RECT, RECT) {
    unsafe {
        let mut info: MONITORINFO = zeroed();
        info.cbSize = size_of::<MONITORINFO>() as u32;
        GetMonitorInfoW(MonitorFromPoint(at, MONITOR_DEFAULTTONEAREST), &mut info);
        (info.rcWork, info.rcMonitor)
    }
}
fn work_area(at: POINT) -> RECT {
    monitor(at).0
}
fn fills_monitor(r: &RECT) -> bool {
    let all = monitor(POINT { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }).1;
    (r.left, r.top, r.right, r.bottom) == (all.left, all.top, all.right, all.bottom)
}
fn place(hwnd: HWND, r: &RECT) {
    let (w, h) = (r.right - r.left, r.bottom - r.top);
    unsafe { SetWindowPos(hwnd, null_mut(), r.left, r.top, w, h, SWP_NOZORDER | SWP_NOACTIVATE) };
}

/// Janela pequena no centro do monitor em uso, sem redimensionar à mão. Devolve
/// a moldura invisível em volta (soma das laterais e a de baixo) e a área livre.
pub fn center(hwnd: HWND, (w, h): (f64, f64)) -> ((i32, i32), RECT) {
    OPENING.store(true, Relaxed);
    let mut mouse = POINT { x: 0, y: 0 };
    unsafe { GetCursorPos(&mut mouse) };
    let area = work_area(mouse);
    // Primeiro vai para o monitor certo, que pode ter outra escala.
    place(hwnd, &RECT { left: area.left, top: area.top, right: area.left + 400, bottom: area.top + 280 });
    let (r, (_, cw, ch), scale) = (outer(hwnd), client(hwnd), scale(hwnd));
    let edge = (r.right - r.left - cw, r.bottom - r.top - ch);
    let (w, h) = (px(w, scale) + edge.0, px(h, scale) + edge.1);
    let left = (area.left + area.right - w) / 2;
    let top = (area.top + area.bottom - h) / 2;
    place(hwnd, &RECT { left, top, right: left + w, bottom: top + h });
    (edge, area)
}

/// A abertura: o conteúdo já nasce no tamanho final, centralizado atrás da janela
/// pequena, e fica parado na tela enquanto ela cresce em volta dele.
pub struct Opening {
    hwnd: HWND,
    /// Largura e altura do conteúdo.
    pub size: (i32, i32),
    /// Moldura invisível em volta do conteúdo: soma das laterais e a de baixo.
    edge: (i32, i32),
    grow: Option<Grow>,
}

struct Grow {
    start: Instant,
    from: RECT,
    to: RECT,
    /// Canto do conteúdo na tela, antes e depois.
    origin: (POINT, POINT),
    /// Janela interna do layout.
    content: HWND,
    running: Arc<AtomicBool>,
}

impl Opening {
    pub fn new(hwnd: HWND) -> Self {
        let (edge, area) = center(hwnd, SMALL);
        let scale = scale(hwnd);
        let size = (
            px(FULL.0, scale).min(area.right - area.left - edge.0),
            px(FULL.1, scale).min(area.bottom - area.top - edge.1),
        );
        Self { hwnd, size, edge, grow: None }
    }

    /// Onde o conteúdo fica dentro da janela agora.
    pub fn offset(&self) -> (i32, i32) {
        let (at, w, h) = client(self.hwnd);
        match &self.grow {
            None => ((w - self.size.0) / 2, (h - self.size.1) / 2),
            Some(g) => {
                let t = g.progress();
                (mix(g.origin.0.x, g.origin.1.x, t) - at.x, mix(g.origin.0.y, g.origin.1.y, t) - at.y)
            }
        }
    }

    /// Move o conteúdo para o lugar dele; alse se a janela não está crescendo.
    pub fn slide(&self) -> bool {
        let Some(g) = &self.grow else { return false };
        let (x, y) = self.offset();
        const KEEP: u32 = SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE;
        unsafe { SetWindowPos(g.content, null_mut(), x, y, 0, 0, KEEP) };
        true
    }

    /// Começa a crescer; `tick` é chamado uma vez por quadro do monitor.
    pub fn start(&mut self, tick: impl Fn() + Send + 'static) {
        if self.grow.is_some() {
            return;
        }
        // Vale também se estiver minimizada: o lugar para onde ela volta.
        let from = unsafe {
            let mut p: WINDOWPLACEMENT = zeroed();
            p.length = size_of::<WINDOWPLACEMENT>() as u32;
            GetWindowPlacement(self.hwnd, &mut p);
            if IsIconic(self.hwnd) != 0 { p.rcNormalPosition } else { outer(self.hwnd) }
        };
        let at = POINT { x: from.left + self.edge.0 / 2, y: from.top };
        let cw = from.right - from.left - self.edge.0;
        let ch = from.bottom - from.top - self.edge.1;
        let (w, h) = (self.size.0 + self.edge.0, self.size.1 + self.edge.1);
        let middle = POINT { x: (from.left + from.right) / 2, y: (from.top + from.bottom) / 2 };
        let area = work_area(middle);
        let left = (middle.x - w / 2).min(area.right - w).max(area.left);
        let top = (middle.y - h / 2).min(area.bottom - h).max(area.top);
        let origin = (
            POINT { x: at.x + (cw - self.size.0) / 2, y: at.y + (ch - self.size.1) / 2 },
            POINT { x: left + at.x - from.left, y: top + at.y - from.top },
        );
        // O layout é o primeiro filho criado, então é o último da pilha.
        let content = unsafe { GetWindow(GetWindow(self.hwnd, GW_CHILD), GW_HWNDLAST) };
        let running = Arc::new(AtomicBool::new(true));
        let alive = running.clone();
        std::thread::spawn(move || {
            while alive.load(Relaxed) {
                // Espera o próximo quadro da tela.
                if unsafe { DwmFlush() } != 0 {
                    std::thread::sleep(Duration::from_millis(8));
                }
                tick();
            }
        });
        let to = RECT { left, top, right: left + w, bottom: top + h };
        self.grow = Some(Grow { start: Instant::now(), from, to, origin, content, running });
    }

    /// Avança a janela; devolve `true` quando ela chegou ao tamanho final.
    pub fn step(&self, skip: bool) -> bool {
        let Some(g) = &self.grow else { return false };
        // Maximizada pelo Windows no meio do caminho: já está grande.
        if unsafe { IsZoomed(self.hwnd) } != 0 {
            return true;
        }
        // Minimizada: só guarda o tamanho com que ela vai voltar.
        if unsafe { IsIconic(self.hwnd) } != 0 {
            unsafe {
                let mut p: WINDOWPLACEMENT = zeroed();
                p.length = size_of::<WINDOWPLACEMENT>() as u32;
                GetWindowPlacement(self.hwnd, &mut p);
                p.rcNormalPosition = g.to;
                SetWindowPlacement(self.hwnd, &p);
            }
            return true;
        }
        let t = if skip { 1.0 } else { g.progress() };
        place(self.hwnd, &RECT {
            left: mix(g.from.left, g.to.left, t),
            top: mix(g.from.top, g.to.top, t),
            right: mix(g.from.right, g.to.right, t),
            bottom: mix(g.from.bottom, g.to.bottom, t),
        });
        t >= 1.0
    }
}

impl Drop for Opening {
    fn drop(&mut self) {
        OPENING.store(false, Relaxed);
        if let Some(g) = &self.grow {
            g.running.store(false, Relaxed);
        }
    }
}

impl Grow {
    /// De 0 a 1, começando e terminando devagar.
    fn progress(&self) -> f64 {
        let t = (self.start.elapsed().as_secs_f64() / GROW.as_secs_f64()).min(1.0);
        if t < 0.5 { 4.0 * t * t * t } else { 1.0 - (2.0 - 2.0 * t).powi(3) / 2.0 }
    }
}

fn mix(a: i32, b: i32, t: f64) -> i32 {
    (a as f64 + (b - a) as f64 * t).round() as i32
}
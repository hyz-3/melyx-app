// Sem janela de console.
#![windows_subsystem = "windows"]

mod autostart;
mod frame;
mod installer;
mod update;

use frame::Opening;

use std::{borrow::Cow, fs, path::PathBuf, ptr::null, sync::Arc, time::{Duration, Instant}};

use serde_json::{Value, json};
use tao::{
    dpi::{LogicalSize, PhysicalPosition, PhysicalSize},
    event::{Event, StartCause, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    platform::windows::{IconExtWindows, WindowBuilderExtWindows, WindowExtWindows},
    window::{Fullscreen, Icon as WindowIcon, ResizeDirection, Theme, Window, WindowBuilder},
};
use tray_icon::{
    Icon as TrayIconImage, MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent,
    menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem},
};
use webview2_com::{
    AcceleratorKeyPressedEventHandler, CallDevToolsProtocolMethodCompletedHandler,
    Microsoft::Web::WebView2::Win32::COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
};
use windows_core::HSTRING;
use windows_sys::Win32::{
    Foundation::{ERROR_ALREADY_EXISTS, GetLastError},
    System::Threading::{
        CreateEventW, INFINITE, OpenProcess, PROCESS_SYNCHRONIZE, SetEvent, WaitForSingleObject,
    },
    UI::{
        Input::KeyboardAndMouse::{GetKeyState, VK_BROWSER_BACK, VK_BROWSER_FORWARD, VK_BROWSER_REFRESH, VK_CONTROL, VK_F5, VK_LEFT, VK_MENU, VK_RIGHT, VK_SHIFT},
        Shell::ShellExecuteW,
        WindowsAndMessaging::{
            ASFW_ANY, AllowSetForegroundWindow, MB_ICONERROR, MessageBoxW, SW_SHOWNORMAL,
        },
    },
};
use wry::{
    MemoryUsageLevel, NewWindowResponse, PageLoadEvent, Rect, WebContext, WebView, WebViewBuilder,
    WebViewBuilderExtWindows, WebViewExtWindows, http,
};

const NAME: &str = "MELYX";
const MUSIC: &str = "https://music.youtube.com/";
const SPOTIFY: &str = "https://open.spotify.com/";
/// Segundos até o serviço que ficou de lado voltar à página inicial.
const IDLE: u64 = 5 * 60;
/// Altura da faixa de cima, a mesma do CSS (--strip).
const STRIP: f64 = 52.0;
/// O app se reabriu sozinho para atualizar. Se a troca falhar, não tenta de novo
/// por conta própria: fica o botão Atualizar.
const AUTO: &str = "--auto";
/// Recurso gravado no .exe por tools/set-icon.ps1.
const ICON: u16 = 1;

#[derive(Clone, Copy, PartialEq)]
enum View {
    /// O layout do MELYX, com o YouTube Music escondido por baixo.
    Ui,
    /// O site do YouTube Music à mostra (login ou visual original).
    Site,
    Spotify,
}

enum UserEvent {
    Show,
    Menu(String),
    SyncAutostart,
    FromUi(Value),
    FromEngine(Value),
    SpotifyTitle(String),
    SpotifySettled,
    Pieces(Value),
    Snapshot(Value),
    /// Uma etapa real do carregamento terminou.
    Step(&'static str),
    /// Ctrl+R: fecha e abre o app inteiro, com estes argumentos.
    Restart(Vec<String>),
    /// O que a procura por versões novas encontrou.
    Update(update::News),
    /// Novo quadro da tela enquanto a janela cresce.
    Frame,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

/// Janelas de login ficam no app; qualquer outro link abre no navegador padrão.
fn on_new_window(url: String) -> NewWindowResponse {
    const LOGIN: [&str; 4] = [
        "https://accounts.google.com/",
        "https://accounts.spotify.com/",
        "https://appleid.apple.com/",
        "https://www.facebook.com/",
    ];
    if LOGIN.iter().any(|l| url.starts_with(l)) {
        return NewWindowResponse::Allow;
    }
    if url.starts_with("https://") {
        let (op, target) = (wide("open"), wide(&url));
        unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                target.as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            );
        }
    }
    NewWindowResponse::Deny
}

/// Arquivos do layout, embutidos no .exe.
fn serve(path: &str) -> http::Response<Cow<'static, [u8]>> {
    let (kind, body): (&str, &'static [u8]) = match path {
        "/install" => ("text/html; charset=utf-8", include_bytes!("ui/install.html")),
        "/install.css" => ("text/css; charset=utf-8", include_bytes!("ui/install.css")),
        "/install.js" => ("text/javascript; charset=utf-8", include_bytes!("ui/install.js")),
        "/" => ("text/html; charset=utf-8", include_bytes!("ui/index.html")),
        "/style.css" => ("text/css; charset=utf-8", include_bytes!("ui/style.css")),
        "/splash.js" => ("text/javascript; charset=utf-8", include_bytes!("ui/splash.js")),
        "/mark.js" => ("text/javascript; charset=utf-8", include_bytes!("ui/mark.js")),
        "/mark.webp" => ("image/webp", include_bytes!("ui/mark.webp")),
        "/app.js" => ("text/javascript; charset=utf-8", include_bytes!("ui/app.js")),
        "/logo.png" => ("image/png", include_bytes!("ui/logo.png")),
        _ => return http::Response::builder().status(404).body(Cow::Borrowed(&[][..])).unwrap(),
    };
    http::Response::builder()
        .header("Content-Type", kind)
        .body(Cow::Borrowed(body))
        .unwrap()
}

/// Aceita mensagens só da página esperada.
fn ipc<T: 'static>(
    proxy: EventLoopProxy<T>,
    host: &'static str,
    wrap: fn(Value) -> T,
) -> impl Fn(http::Request<String>) + 'static {
    move |req| {
        if req.uri().host() == Some(host)
            && let Ok(msg) = serde_json::from_str(req.body())
        {
            let _ = proxy.send_event(wrap(msg));
        }
    }
}

/// Avisa quando a página começou e quando terminou de carregar.
fn loads(
    proxy: EventLoopProxy<UserEvent>,
    started: &'static str,
    finished: &'static str,
) -> impl Fn(PageLoadEvent, String) + 'static {
    move |event, _| {
        let _ = proxy.send_event(UserEvent::Step(match event {
            PageLoadEvent::Started => started,
            PageLoadEvent::Finished => finished,
        }));
    }
}

/// Ctrl+R em qualquer tela reinicia o app, em vez de só recarregar a página.
/// Com `keep`, a tela também não recarrega nem volta: isso derrubaria a música.
fn listen_restart(webview: &WebView, proxy: EventLoopProxy<UserEvent>, keep: bool) {
    let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        let (mut kind, mut key) = (Default::default(), 0);
        unsafe {
            args.KeyEventKind(&mut kind)?;
            args.VirtualKey(&mut key)?;
            let held = |k: u16| GetKeyState(k as i32) < 0;
            if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                && key == b'R' as u32
                && held(VK_CONTROL)
                && !held(VK_SHIFT)
                && !held(VK_MENU)
            {
                args.SetHandled(true)?;
                let _ = proxy.send_event(UserEvent::Restart(Vec::new()));
            }
            let key = key as u16;
            let leaves = matches!(key, VK_F5 | VK_BROWSER_BACK | VK_BROWSER_FORWARD | VK_BROWSER_REFRESH)
                || (matches!(key, VK_LEFT | VK_RIGHT) && held(VK_MENU));
            if keep && leaves {
                args.SetHandled(true)?;
            }
        }
        Ok(())
    }));
    let mut token = 0;
    let _ = unsafe { webview.controller().add_AcceleratorKeyPressed(&handler, &mut token) };
}

struct Player {
    /// A abertura, enquanto a janela ainda não chegou ao tamanho do app.
    opening: Option<Opening>,
    /// Etapas prontas antes de o layout conseguir ouvir.
    steps: Vec<&'static str>,
    window: Window,
    context: WebContext,
    proxy: EventLoopProxy<UserEvent>,
    ui: WebView,
    engine: WebView,
    /// Carregado em segundo plano logo depois do YouTube Music.
    spotify: Option<WebView>,
    /// O Spotify precisa desenhar (fora da janela) para carregar ou ser fotografado.
    spotify_busy: bool,
    view: View,
    /// O navegador só carrega áudio de uma página que já esteve visível: na
    /// primeira música, o motor acende fora da área da janela.
    warmed: bool,
    /// Onde o vídeo da música aparece no layout (x, y, largura, altura em px do CSS).
    video: Option<[f64; 4]>,
    /// Quando o serviço que ficou de lado volta à página inicial.
    idle_at: Option<Instant>,
    idle: Duration,
}
fn builder<'a>(context: &'a mut WebContext) -> WebViewBuilder<'a> {
    WebViewBuilder::new_with_web_context(context)
        .with_background_color((16, 14, 20, 255))
        // Mantém o SmartScreen (o padrão do wry desliga) e deixa o layout mandar
        // tocar: o clique acontece em outra webview.
        .with_additional_browser_args(
            "--disable-features=msWebOOUI,msPdfOOUI --autoplay-policy=no-user-gesture-required",
        )
        .with_new_window_req_handler(|url, _| on_new_window(url))
}

impl Player {
    fn new(
        window: Window,
        mut context: WebContext,
        proxy: EventLoopProxy<UserEvent>,
        opening: Option<Opening>,
    ) -> Self {
        // A ordem importa: o que é criado depois fica por cima do layout.
        // A abertura precisa saber o tamanho final antes de a janela chegar nele.
        let scale = window.scale_factor();
        let full = opening.as_ref().map(|o| [o.size.0 as f64 / scale, o.size.1 as f64 / scale]);
        let ui = builder(&mut context)
            .with_custom_protocol("melyx".into(), |_, req| serve(req.uri().path()))
            .with_url("melyx://localhost/")
            .with_initialization_script(format!(
                "window.opening={};window.version={};window.retried={}",
                json!(full),
                json!(env!("CARGO_PKG_VERSION")),
                std::env::args().any(|a| a == AUTO)
            ))
            .with_navigation_handler(|url| {
                url.starts_with("http://melyx.localhost/") || url.starts_with("melyx://localhost/")
            })
            .with_ipc_handler(ipc(proxy.clone(), "melyx.localhost", UserEvent::FromUi))
            .build_as_child(&window)
            .expect("não foi possível criar o layout");
        let engine = builder(&mut context)
            .with_url(MUSIC)
            .with_visible(false)
            .with_initialization_script(include_str!("engine.js"))
            .with_on_page_load_handler(loads(proxy.clone(), "music-start", "music-page"))
            .with_ipc_handler(ipc(proxy.clone(), "music.youtube.com", UserEvent::FromEngine))
            .build_as_child(&window)
            .expect("não foi possível iniciar o WebView2");
        // MELYX_IDLE (segundos) existe para os testes.
        let idle = std::env::var("MELYX_IDLE").ok().and_then(|s| s.parse().ok()).unwrap_or(IDLE);
        let player = Self {
            opening,
            steps: Vec::new(),
            window,
            context,
            proxy,
            ui,
            engine,
            spotify: None,
            spotify_busy: false,
            view: View::Ui,
            warmed: false,
            video: None,
            idle_at: None,
            idle: Duration::from_secs(idle),
        };
        for webview in [&player.ui, &player.engine] {
            listen_restart(webview, player.proxy.clone(), true);
        }
        player.layout();
        player.park();
        player
    }

    /// O layout ocupa sempre a janela toda; o site em uso fica por cima, abaixo
    /// da faixa. Os outros ficam estacionados fora da área visível.
    fn layout(&self) {
        if let Some(opening) = &self.opening {
            // Crescendo, o conteúdo só muda de lugar: redimensionar custaria quadros.
            if opening.slide() {
                return;
            }
            let ((x, y), (w, h)) = (opening.offset(), opening.size);
            let _ = self.ui.set_bounds(Rect {
                position: PhysicalPosition::new(x, y).into(),
                size: PhysicalSize::new(w as u32, h as u32).into(),
            });
            return;
        }
        let size = self.window.inner_size();
        let strip = ((STRIP * self.window.scale_factor()).round() as u32).min(size.height);
        let rect = |y: u32, h: u32| Rect {
            position: PhysicalPosition::new(0, y as i32).into(),
            size: PhysicalSize::new(size.width, h).into(),
        };
        let place = |on: bool| rect(if on { strip } else { size.height }, size.height - strip);
        let _ = self.ui.set_bounds(rect(0, size.height));
        let scale = self.window.scale_factor();
        let _ = self.engine.set_bounds(match self.video {
            Some([x, y, w, h]) if self.view == View::Ui => Rect {
                position: PhysicalPosition::new((x * scale).round() as i32, (y * scale).round() as i32).into(),
                size: PhysicalSize::new((w * scale).round() as u32, (h * scale).round() as u32).into(),
            },
            _ => place(self.view == View::Site),
        });
        if let Some(spotify) = &self.spotify {
            let _ = spotify.set_bounds(place(self.view == View::Spotify));
        }
    }

    /// Na abertura, os sites carregam no tamanho final, bem abaixo da janela.
    fn park(&self) {
        let Some(opening) = &self.opening else { return };
        let strip = (STRIP * self.window.scale_factor()).round() as i32;
        let (w, h) = opening.size;
        for site in [Some(&self.engine), self.spotify.as_ref()].into_iter().flatten() {
            let _ = site.set_bounds(Rect {
                position: PhysicalPosition::new(0, h * 3).into(),
                size: PhysicalSize::new(w as u32, (h - strip) as u32).into(),
            });
        }
    }

    fn opened(&mut self) {
        self.opening = None;
        self.layout();
        self.tell(&json!({ "ev": "opened" }));
    }

    fn step(&mut self, name: &'static str) {
        self.steps.push(name);
        self.tell(&json!({ "ev": "step", "name": name }));
    }

    fn load_spotify(&mut self, url: Option<&str>) {
        self.spotify_busy = true;
        if let Some(spotify) = &self.spotify {
            awake(spotify, true);
            let _ = spotify.load_url(url.unwrap_or(SPOTIFY));
            return;
        }
        let proxy = self.proxy.clone();
        self.spotify = builder(&mut self.context)
            .with_url(url.unwrap_or(SPOTIFY))
            .with_visible(false)
            .with_initialization_script(include_str!("spotify.js"))
            .with_on_page_load_handler(loads(self.proxy.clone(), "spotify-start", "spotify-page"))
            .with_ipc_handler(ipc(self.proxy.clone(), "open.spotify.com", |_| UserEvent::SpotifySettled))
            .with_document_title_changed_handler(move |t| {
                let _ = proxy.send_event(UserEvent::SpotifyTitle(t));
            })
            .build_as_child(&self.window)
            .ok();
        self.layout();
        self.park();
        if let Some(spotify) = &self.spotify {
            listen_restart(spotify, self.proxy.clone(), false);
            awake(spotify, true);
        }
    }

    /// Fotografa o Spotify para a animação de troca: primeiro onde está cada
    /// elemento, depois a imagem.
    fn snap(&mut self) {
        let Some(spotify) = &self.spotify else { return };
        self.spotify_busy = true;
        awake(spotify, true);
        let proxy = self.proxy.clone();
        let _ = spotify.evaluate_script_with_callback("window.__melyxPieces?.()", move |json| {
            let pieces = serde_json::from_str(&json).unwrap_or(Value::Null);
            let _ = proxy.send_event(UserEvent::Pieces(pieces));
        });
    }

    fn capture(&self, pieces: Value) {
        let Some(spotify) = &self.spotify else { return };
        let proxy = self.proxy.clone();
        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, json| {
            let shot: Value = serde_json::from_str(&json).unwrap_or(Value::Null);
            let _ = proxy.send_event(UserEvent::Snapshot(json!({
                "ev": "snap", "pieces": pieces, "image": shot["data"],
            })));
            Ok(())
        }));
        unsafe {
            let _ = spotify.webview().CallDevToolsProtocolMethod(
                &HSTRING::from("Page.captureScreenshot"),
                &HSTRING::from(r#"{"format":"jpeg","quality":92}"#),
                &done,
            );
        }
    }

    fn set_view(&mut self, view: View, url: Option<&str>) {
        let was_spotify = self.view == View::Spotify;
        let is_spotify = view == View::Spotify;
        if is_spotify && (self.spotify.is_none() || url.is_some()) {
            self.load_spotify(url);
        }
        if was_spotify != is_spotify {
            // Trocar de serviço pausa o outro e começa a contar o tempo parado.
            if is_spotify {
                run(&self.engine, &json!({ "cmd": "pause" }));
            } else if let Some(spotify) = &self.spotify {
                run(spotify, &json!({ "cmd": "pause" }));
            }
            self.idle_at = Some(Instant::now() + self.idle);
        }
        // Saiu no meio do login: volta o motor para o YouTube Music.
        if self.view == View::Site
            && view != View::Site
            && !self.engine.url().is_ok_and(|u| u.starts_with(MUSIC))
        {
            self.restart_music("restart");
        }
        self.view = view;
        self.refresh(true);
    }

    fn restart_music(&mut self, why: &str) {
        self.tell(&json!({ "ev": why }));
        self.warmed = false;
        let _ = self.engine.load_url(MUSIC);
    }

    /// O serviço que ficou de lado volta ao início e solta a memória.
    fn rest(&mut self) {
        self.idle_at = None;
        if self.view == View::Spotify {
            self.restart_music("idle");
        } else if self.spotify.is_some() {
            self.load_spotify(None);
        }
    }

    fn refresh(&self, shown: bool) {
        self.layout();
        awake(&self.ui, shown);
        let watching = self.view == View::Ui && self.video.is_some();
        awake(&self.engine, shown && (self.view == View::Site || watching));
        if let Some(spotify) = &self.spotify {
            awake(spotify, self.spotify_busy || (shown && self.view == View::Spotify));
        }
    }

    /// Repassa um comando do layout ao YouTube Music.
    fn music(&self, msg: &Value) {
        if !self.warmed && matches!(msg["cmd"].as_str(), Some("play" | "toggle")) {
            awake(&self.engine, true);
        }
        run(&self.engine, msg);
    }
    fn show(&self) {
        self.window.set_visible(true);
        self.window.set_minimized(false);
        self.window.set_focus();
        self.refresh(true);
    }

    fn hide(&self) {
        self.window.set_visible(false);
        self.refresh(false);
    }

    /// Envia um evento ao layout.
    fn tell(&self, msg: &Value) {
        let _ = self.ui.evaluate_script(&format!("window.melyx?.({msg})"));
    }

    /// Tocar/pausar, próxima e anterior vão para o serviço em uso.
    fn control(&self, cmd: &str) {
        match (&self.spotify, self.view) {
            (Some(spotify), View::Spotify) => run(spotify, &json!({ "cmd": cmd })),
            _ => self.tell(&json!({ "ev": "press", "cmd": cmd })),
        }
    }
}
fn run(webview: &WebView, msg: &Value) {
    let _ = webview.evaluate_script(&format!("window.__melyx?.({msg})"));
}

fn awake(webview: &WebView, on: bool) {
    let level = if on { MemoryUsageLevel::Normal } else { MemoryUsageLevel::Low };
    let _ = webview.set_memory_usage_level(level);
    let _ = webview.set_visible(on);
}

/// Onde ficam cookies e logins. Na versão portátil, ao lado do .exe.
fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("MELYX_DATA") {
        return dir.into();
    }
    if let Some(dir) = installer::portable_dir() {
        return dir.join("dados");
    }
    let local = PathBuf::from(std::env::var_os("LOCALAPPDATA").expect("LOCALAPPDATA ausente"));
    let (dir, old) = (local.join(NAME), local.join("dueto"));
    // O app já se chamou Dueto: traz os logins de lá.
    if !dir.exists() && old.exists() && fs::rename(&old, &dir).is_err() {
        return old;
    }
    dir
}

fn main() {
    std::panic::set_hook(Box::new(|info| {
        let (text, title) = (wide(&format!("O app encontrou um erro:\n\n{info}")), wide(NAME));
        unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_ICONERROR) };
    }));

    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("--install") => return installer::run(),
        Some("--uninstall") => return installer::uninstall(),
        _ => {}
    }
    // Cookies e logins ficam aqui, separados do navegador.
    let data_dir = data_dir();
    let _ = fs::create_dir_all(&data_dir);
    let link_file = data_dir.join("abrir.txt");

    let link = args.iter().find(|a| a.starts_with("https://") || a.starts_with("spotify:"));

    // Reiniciando: espera o app anterior terminar de fechar.
    if let Some(pid) = args.iter().find_map(|a| a.strip_prefix("--after=")?.parse().ok()) {
        unsafe {
            let old = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            if !old.is_null() {
                WaitForSingleObject(old, 10_000);
            }
        }
    }

    // Instância única: abrir de novo mostra a janela e repassa o link, se houver.
    // Com dados de teste, a cópia não se mistura com o app instalado.
    let own = |name: &str| match std::env::var("MELYX_DATA") {
        Ok(_) => wide(&format!("{name}-teste")),
        Err(_) => wide(name),
    };
    let event_name = own(installer::RUNNING);
    let (signal, already_running) = unsafe {
        let handle = CreateEventW(null(), 0, 0, event_name.as_ptr());
        (handle as usize, GetLastError() == ERROR_ALREADY_EXISTS)
    };
    if already_running {
        if let Some(link) = link {
            let _ = fs::write(&link_file, link);
        }
        unsafe {
            AllowSetForegroundWindow(ASFW_ANY);
            SetEvent(signal as _);
        }
        return;
    }
    if update::apply(&data_dir, &args) {
        return;
    }
    let mut pending_link = link.cloned();

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();

    let proxy = event_loop.create_proxy();
    std::thread::spawn(move || {
        while unsafe { WaitForSingleObject(signal as _, INFINITE) } == 0 {
            let _ = proxy.send_event(UserEvent::Show);
        }
    });

    // O instalador e o desinstalador pedem para o app fechar por aqui.
    let quit = unsafe { CreateEventW(null(), 0, 0, own(installer::QUIT).as_ptr()) } as usize;
    let proxy = event_loop.create_proxy();
    std::thread::spawn(move || {
        if unsafe { WaitForSingleObject(quit as _, INFINITE) } == 0 {
            let _ = proxy.send_event(UserEvent::Menu("quit".into()));
        }
    });

    let proxy = event_loop.create_proxy();
    MenuEvent::set_event_handler(Some(Arc::new(move |e: MenuEvent| {
        let _ = proxy.send_event(UserEvent::Menu(e.id.0.to_string()));
    })));

    let proxy = event_loop.create_proxy();
    TrayIconEvent::set_event_handler(Some(move |e: TrayIconEvent| {
        if let TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } = e
        {
            let _ = proxy.send_event(UserEvent::Show);
        } else if matches!(e, TrayIconEvent::Enter { .. }) {
            // A opção pode ter sido mudada no Gerenciador de Tarefas.
            let _ = proxy.send_event(UserEvent::SyncAutostart);
        }
    }));

    // Usado ao iniciar com o Windows: abre direto na bandeja.
    let start_hidden = args.iter().any(|a| a == "--tray");

    let window = WindowBuilder::new()
        .with_title(NAME)
        .with_theme(Some(Theme::Dark))
        // Aparece quando a abertura já está desenhada.
        .with_visible(false)
        .with_inner_size(LogicalSize::new(1240.0, 800.0))
        .with_window_icon(WindowIcon::from_resource(ICON, Some(PhysicalSize::new(32, 32))).ok())
        .with_taskbar_icon(WindowIcon::from_resource(ICON, Some(PhysicalSize::new(64, 64))).ok())
        .build(&event_loop)
        .expect("não foi possível criar a janela");

    frame::remove_title_bar(window.hwnd() as _);

    let opening = (!start_hidden).then(|| Opening::new(window.hwnd() as _));
    if opening.is_some() {
        // Se o layout falhar, a janela aparece mesmo assim.
        let proxy = event_loop.create_proxy();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(4));
            let _ = proxy.send_event(UserEvent::Step("late"));
        });
    }

    let proxy = event_loop.create_proxy();
    update::watch(data_dir.clone(), !start_hidden, move |news| {
        let _ = proxy.send_event(UserEvent::Update(news));
    });

    let context = WebContext::new(Some(data_dir));
    let mut player = Player::new(window, context, event_loop.create_proxy(), opening);
    if start_hidden {
        player.hide();
    }

    let autostart_item =
        CheckMenuItem::with_id("autostart", "Iniciar com o Windows", true, autostart::is_on(), None);
    let mut tray = None;
    let mut ui_ready = false;
    let mut update = None;
    let mut preparing = false;
    let mut shown = start_hidden;
    let mut untouched = start_hidden && !args.iter().any(|a| a == AUTO);
    // Link que abriu o app: segue junto se a abertura virar uma atualização.
    let mut first_link = pending_link.clone();

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        let mut title = None;
        match event {
            Event::NewEvents(StartCause::Init) => {
                let item = |id: &str, text: &str| MenuItem::with_id(id, text, true, None);
                let menu = Menu::with_items(&[
                    &item("open", "Abrir"),
                    &item("site", "Usar visual original do YouTube Music"),
                    &PredefinedMenuItem::separator(),
                    &item("toggle", "Tocar / pausar"),
                    &item("next", "Próxima"),
                    &item("prev", "Anterior"),
                    &PredefinedMenuItem::separator(),
                    &autostart_item,
                    &PredefinedMenuItem::separator(),
                    &item("quit", "Sair"),
                ])
                .expect("não foi possível criar o menu");
                tray = Some(
                    TrayIconBuilder::new()
                        .with_tooltip(NAME)
                        .with_icon(
                            TrayIconImage::from_resource(ICON, Some((32, 32)))
                                .expect("ícone ausente no .exe"),
                        )
                        .with_menu(Box::new(menu))
                        .with_menu_on_left_click(false)
                        .build()
                        .expect("não foi possível criar o ícone da bandeja"),
                );
            }
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => player.hide(),
            Event::WindowEvent {
                event: WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. },
                ..
            } => {
                player.layout();
                if player.opening.is_some() {
                    return;
                }
                player.tell(&json!({ "ev": "window", "max": player.window.is_maximized() }));
            }
            // A janela em si não tem nada para digitar: o foco vai para a tela em uso.
            Event::WindowEvent { event: WindowEvent::Focused(true), .. } => {
                let _ = match (&player.spotify, player.view) {
                    (Some(spotify), View::Spotify) => spotify.focus(),
                    (_, View::Site) => player.engine.focus(),
                    _ => player.ui.focus(),
                };
            }
            Event::UserEvent(UserEvent::Update(news)) => match news {
                update::News::Nothing => player.step("update"),
                update::News::Loading(version, pct) => {
                    player.tell(&json!({ "ev": "updating", "version": version, "pct": pct }));
                }
                update::News::Ready(version) => {
                    // Abriu com o Windows e ninguém usou ainda: troca agora, sem aparecer.
                    if untouched {
                        let args = vec!["--tray".to_owned(), AUTO.to_owned()];
                        let _ = player.proxy.send_event(UserEvent::Restart(args));
                    }
                    player.tell(&json!({ "ev": "update", "version": version }));
                    update = Some(version);
                }
            },            Event::UserEvent(UserEvent::Restart(args)) => {
                let again = std::env::current_exe().and_then(|exe| {
                    std::process::Command::new(exe)
                        .args(args)
                        .arg(format!("--after={}", std::process::id()))
                        .spawn()
                });
                if again.is_ok() {
                    // A janela nova pode vir para a frente.
                    unsafe { AllowSetForegroundWindow(ASFW_ANY) };
                    tray.take();
                    *control_flow = ControlFlow::Exit;
                    return;
                }
            }
            Event::UserEvent(UserEvent::Show) => {
                untouched = false;
                player.show();
                if let Ok(link) = fs::read_to_string(&link_file) {
                    let _ = fs::remove_file(&link_file);
                    if ui_ready {
                        player.tell(&json!({ "ev": "link", "url": link }));
                    } else {
                        first_link = Some(link.clone());
                        pending_link = Some(link);
                    }
                }
            }
            Event::UserEvent(UserEvent::SyncAutostart) => {
                autostart_item.set_checked(autostart::is_on())
            }
            Event::UserEvent(UserEvent::FromEngine(msg)) => {
                let state = &msg["state"];
                if state["playing"] == true {
                    untouched = false;
                }
                if !player.warmed && state["moving"] == true && state["time"].as_f64() > Some(0.5) {
                    player.warmed = true;
                    if player.view != View::Site && player.video.is_none() {
                        awake(&player.engine, false);
                    }
                }
                // Com o YouTube Music pronto, o Spotify carrega em segundo plano.
                if msg["ev"] == "ready" && player.spotify.is_none() {
                    player.load_spotify(None);
                }
                player.tell(&msg);
            }
            Event::UserEvent(UserEvent::Step("late")) => {
                if !std::mem::replace(&mut shown, true) {
                    player.show();
                }
            }
            Event::UserEvent(UserEvent::Step(name)) => {
                player.step(name);
                // Página nova: precisa acender de novo para tocar.
                if name == "music-start" {
                    player.warmed = false;
                }
                // Na abertura, os dois serviços carregam ao mesmo tempo.
                if name == "music-start" && player.opening.is_some() && player.spotify.is_none() {
                    player.load_spotify(None);
                }
            }
            Event::UserEvent(UserEvent::Frame) => {
                if player.opening.as_ref().is_some_and(|o| o.step(false)) {
                    player.opened();
                }
                player.layout();
            }
            Event::UserEvent(UserEvent::SpotifySettled) => {
                player.step("spotify-ready");
                player.snap();
            }
            Event::UserEvent(UserEvent::Pieces(pieces)) => player.capture(pieces),
            Event::UserEvent(UserEvent::Snapshot(msg)) => {
                player.tell(&msg);
                player.step("spotify-photo");
                player.spotify_busy = false;
                if player.view != View::Spotify && !preparing
                    && let Some(spotify) = &player.spotify
                {
                    awake(spotify, false);
                }
            }
            Event::UserEvent(UserEvent::SpotifyTitle(text)) => {
                if player.view == View::Spotify {
                    title = Some(text);
                }
            }
            Event::UserEvent(UserEvent::FromUi(msg)) => {
                let text = |key: &str| msg[key].as_str().unwrap_or_default();
                match text("app") {
                    // Sem a barra do Windows, o layout faz o papel dela.
                    "drag" => drop(player.window.drag_window()),
                    "grow" => drop(player.window.drag_resize_window(ResizeDirection::North)),
                    "full" => player.window.set_fullscreen(
                        (msg["on"] == true).then_some(Fullscreen::Borderless(None)),
                    ),
                    "min" => player.window.set_minimized(true),
                    "max" => player.window.set_maximized(!player.window.is_maximized()),
                    "close" => player.hide(),
                    // Reabrir já troca os arquivos pela versão baixada.
                    "update" => drop(player.proxy.send_event(UserEvent::Restart(Vec::new()))),
                    // A abertura esperou o download: reabre já na versão nova.
                    "update-now" => {
                        let args = [Some(AUTO.to_owned()), first_link.take()].into_iter().flatten().collect();
                        let _ = player.proxy.send_event(UserEvent::Restart(args));
                    }
                    "painted" => {
                        if !std::mem::replace(&mut shown, true) {
                            player.show();
                        }
                    }
                    // Tudo pronto: a janela cresce até o tamanho do app.
                    "open" => {
                        let proxy = player.proxy.clone();
                        if let Some(opening) = &mut player.opening {
                            opening.start(move || drop(proxy.send_event(UserEvent::Frame)));
                            if msg["now"] == true {
                                opening.step(true);
                                player.opened();
                            }
                        }
                    }
                    "ready" => {
                        ui_ready = true;
                        for name in player.steps.clone() {
                            player.tell(&json!({ "ev": "step", "name": name }));
                        }
                        if let Some(version) = &update {
                            player.tell(&json!({ "ev": "update", "version": version }));
                        }
                        run(&player.engine, &json!({ "cmd": "hello" }));
                        if let Some(link) = pending_link.take() {
                            player.tell(&json!({ "ev": "link", "url": link }));
                        }
                    }
                    // O layout começou a animar: acorda o Spotify fora da janela.
                    "prepare" => {
                        preparing = true;
                        run(&player.engine, &json!({ "cmd": "pause" }));
                        if let Some(spotify) = &player.spotify {
                            awake(spotify, true);
                        }
                    }
                    // Mostra só o vídeo do YouTube Music, no lugar da capa.
                    "video" => {
                        let rect = msg["rect"].as_array().map(|r| {
                            std::array::from_fn(|i| r.get(i).and_then(Value::as_f64).unwrap_or(0.0))
                        });
                        run(&player.engine, &json!({
                            "cmd": "stage", "on": rect.is_some(), "tall": msg["tall"], "size": msg["size"],
                        }));
                        let same = player.video.is_some() == rect.is_some();
                        player.video = rect;
                        if same {
                            player.layout();
                        } else {
                            player.refresh(player.window.is_visible());
                        }
                    }
                    "snap" => player.snap(),
                    "view" => match text("view") {
                        "spotify" => {
                            let url = Some(text("url")).filter(|u| u.starts_with(SPOTIFY));
                            preparing = false;
                            player.set_view(View::Spotify, url);
                        }
                        "site" => player.set_view(View::Site, None),
                        _ => player.set_view(View::Ui, None),
                    },
                    "title" => title = Some(text("text").to_owned()),
                    "reload" => {
                        let _ = match (&player.spotify, player.view) {
                            (Some(spotify), View::Spotify) => spotify.reload(),
                            _ => player.engine.load_url(MUSIC),
                        };
                    }
                    // O resto é para o YouTube Music.
                    _ => player.music(&msg),
                }
            }
            Event::UserEvent(UserEvent::Menu(id)) => match id.as_str() {
                "open" => {
                    untouched = false;
                    player.show();
                }
                "site" => {
                    untouched = false;
                    player.show();
                    player.tell(&json!({ "ev": "site" }));
                }
                "autostart" => {
                    autostart::set(!autostart::is_on());
                    autostart_item.set_checked(autostart::is_on());
                }
                "quit" => {
                    tray.take();
                    *control_flow = ControlFlow::Exit;
                }
                cmd => {
                    untouched = false;
                    player.control(cmd);
                }
            },
            _ => {}
        }
        if player.idle_at.is_some_and(|at| Instant::now() >= at) {
            player.rest();
        }
        if let Some(at) = player.idle_at
            && *control_flow == ControlFlow::Wait
        {
            *control_flow = ControlFlow::WaitUntil(at);
        }
        if let Some(title) = title {
            player.window.set_title(&title);
            if let Some(tray) = &tray {
                // O Windows limita a dica da bandeja a 127 caracteres.
                let _ = tray.set_tooltip(Some(title.chars().take(120).collect::<String>()));
            }
        }
    });
}

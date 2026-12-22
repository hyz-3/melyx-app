//! Instalador e desinstalador. O arquivo que as pessoas baixam (pasta `setup`)
//! só extrai o MELYX para uma pasta temporária e o abre com `--install`.

use std::{
    fs::{self, File},
    io::{self, Read, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::Command,
    ptr::{null, null_mut},
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use tao::{
    dpi::PhysicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    platform::windows::{IconExtWindows, WindowBuilderExtWindows, WindowExtWindows},
    window::{Icon, Theme, WindowBuilder},
};
use windows::Win32::{
    Foundation::HWND,
    System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
        CoTaskMemFree, IPersistFile,
    },
    UI::Shell::{
        FOLDERID_Desktop, FOLDERID_LocalAppData, FOLDERID_Programs, FOS_FORCEFILESYSTEM,
        FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog, IShellLinkW, KF_FLAG_DEFAULT,
        SHGetKnownFolderPath, SIGDN_FILESYSPATH, ShellLink,
    },
};
use windows_core::{GUID, HSTRING, Interface};
use windows_sys::Win32::{
    Foundation::{CloseHandle, ERROR_ALREADY_EXISTS, GetLastError},
    System::{
        Registry::{
            HKEY, HKEY_CURRENT_USER, REG_DWORD, REG_SZ, RegCloseKey, RegCreateKeyW, RegDeleteTreeW,
            RegSetKeyValueW,
        },
        Threading::{CREATE_NO_WINDOW, CreateEventW, SetEvent},
    },
    UI::WindowsAndMessaging::{
        ASFW_ANY, AllowSetForegroundWindow, IDYES, MB_DEFBUTTON2, MB_ICONINFORMATION,
        MB_ICONQUESTION, MB_SETFOREGROUND, MB_YESNO, MessageBoxW,
    },
};
use wry::{Rect, WebContext, http};

use crate::{ICON, NAME, autostart, builder, frame, ipc, serve, wide};

/// Existe enquanto o app está aberto; sinalizar mostra a janela.
pub const RUNNING: &str = "Local\\melyx-show";
/// Sinalizar fecha o app.
pub const QUIT: &str = "Local\\melyx-quit";

pub const EXE: &str = "MELYX.exe";
pub const FILES: [&str; 2] = [EXE, "WebView2Loader.dll"];
/// Marca a cópia portátil: com este arquivo ao lado, os dados ficam na pasta.
const PORTABLE: &str = "portatil.txt";
const UNINSTALL: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\MELYX";
const SIZE: (f64, f64) = (440.0, 430.0);
/// O pacote é pequeno e seria gravado num piscar de olhos: a gravação é
/// espaçada para o progresso poder ser lido.
const PACE: Duration = Duration::from_millis(3200);

enum Msg {
    Ui(Value),
    Tell(Value),
    Picked(PathBuf),
    Installed(Result<PathBuf, String>),
    Close,
}

pub fn exe_dir() -> Option<PathBuf> {
    Some(std::env::current_exe().ok()?.parent()?.to_owned())
}

pub fn portable_dir() -> Option<PathBuf> {
    exe_dir().filter(|dir| dir.join(PORTABLE).is_file())
}

fn known(id: &GUID) -> Option<PathBuf> {
    unsafe {
        let raw = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
        let path = raw.to_string().ok().map(PathBuf::from);
        CoTaskMemFree(Some(raw.as_ptr().cast()));
        path
    }
}

/// Lugar da instalação completa: só do usuário, sem pedir administrador.
pub fn home() -> Option<PathBuf> {
    Some(known(&FOLDERID_LocalAppData)?.join("Programs").join(NAME))
}

fn shortcuts() -> Vec<PathBuf> {
    [known(&FOLDERID_Desktop), known(&FOLDERID_Programs)]
        .into_iter()
        .flatten()
        .map(|dir| dir.join(format!("{NAME}.lnk")))
        .collect()
}

fn com() {
    let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
}

/// Fecha o MELYX, se estiver aberto, e espera ele terminar.
fn close_app() -> bool {
    let running = || unsafe {
        let handle = CreateEventW(null(), 0, 0, wide(RUNNING).as_ptr());
        let exists = GetLastError() == ERROR_ALREADY_EXISTS;
        CloseHandle(handle);
        exists
    };
    if !running() {
        return true;
    }
    unsafe {
        let quit = CreateEventW(null(), 0, 0, wide(QUIT).as_ptr());
        SetEvent(quit);
        CloseHandle(quit);
    }
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(10) {
        if !running() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}

// ---------- Instalação ----------

fn explain(e: io::Error) -> String {
    match e.kind() {
        io::ErrorKind::PermissionDenied => {
            "O Windows não deixou gravar nessa pasta. Escolha outra.".into()
        }
        io::ErrorKind::StorageFull => "Não há espaço livre nesse disco.".into(),
        _ => format!("Não deu para gravar os arquivos ({e})."),
    }
}

fn copy_files(from: &Path, to: &Path, proxy: &EventLoopProxy<Msg>) -> io::Result<u64> {
    fs::create_dir_all(to)?;
    let mut total = 0;
    for name in FILES {
        total += fs::metadata(from.join(name))?.len();
    }
    let start = Instant::now();
    let mut done = 0u64;
    let mut buffer = vec![0u8; 32 * 1024];
    for name in FILES {
        // Só troca o arquivo antigo quando o novo está inteiro.
        let part = to.join(format!("{name}.novo"));
        let (mut input, mut output) = (File::open(from.join(name))?, File::create(&part)?);
        loop {
            let n = input.read(&mut buffer)?;
            if n == 0 {
                break;
            }
            output.write_all(&buffer[..n])?;
            done += n as u64;
            let due = PACE.mul_f64(done as f64 / total as f64);
            std::thread::sleep(due.saturating_sub(start.elapsed()));
            let left = start.elapsed().as_secs_f64() / done as f64 * (total - done) as f64;
            let _ = proxy.send_event(Msg::Tell(json!({
                "ev": "progress", "done": done, "total": total, "left": left,
            })));
        }
        output.sync_all()?;
        drop(output);
        fs::rename(&part, to.join(name))?;
    }
    Ok(total)
}

fn shortcut(at: &Path, exe: &Path) -> windows_core::Result<()> {
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        link.SetPath(&HSTRING::from(exe))?;
        if let Some(dir) = exe.parent() {
            link.SetWorkingDirectory(&HSTRING::from(dir))?;
        }
        link.SetIconLocation(&HSTRING::from(exe), 0)?;
        link.SetDescription(&HSTRING::from("YouTube Music e Spotify em um só app"))?;
        link.cast::<IPersistFile>()?.Save(&HSTRING::from(at), true)
    }
}

/// Aparece em Configurações > Aplicativos instalados.
fn register(dir: &Path, bytes: u64) {
    let key = wide(UNINSTALL);
    let text = |name: &str, value: String| unsafe {
        let value = wide(&value);
        let size = (value.len() * 2) as u32;
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            wide(name).as_ptr(),
            REG_SZ,
            value.as_ptr().cast(),
            size,
        );
    };
    let number = |name: &str, value: u32| unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            wide(name).as_ptr(),
            REG_DWORD,
            (&raw const value).cast(),
            4,
        );
    };
    unsafe {
        let mut handle: HKEY = null_mut();
        RegCreateKeyW(HKEY_CURRENT_USER, key.as_ptr(), &mut handle);
        RegCloseKey(handle);
    }
    let exe = dir.join(EXE);
    text("DisplayName", NAME.into());
    text("DisplayVersion", env!("CARGO_PKG_VERSION").into());
    text("Publisher", NAME.into());
    text("DisplayIcon", exe.display().to_string());
    text("InstallLocation", dir.display().to_string());
    text("UninstallString", format!("\"{}\" --uninstall", exe.display()));
    number("EstimatedSize", (bytes / 1024) as u32);
    number("NoModify", 1);
    number("NoRepair", 1);
}

/// Depois de uma atualização, o Windows passa a mostrar a versão nova.
pub fn updated(dir: &Path) {
    if home().as_deref() == Some(dir) {
        let size = |name| fs::metadata(dir.join(name)).map_or(0, |m| m.len());
        register(dir, FILES.into_iter().map(size).sum());
    }
}

fn install(to: PathBuf, portable: bool, proxy: &EventLoopProxy<Msg>) -> Result<PathBuf, String> {
    com();
    let from = exe_dir().ok_or("Não achei os arquivos do instalador.")?;
    if from == to {
        return Err("Essa é a pasta do próprio instalador. Escolha outra.".into());
    }
    if !close_app() {
        return Err("O MELYX está aberto e não fechou. Feche-o e tente de novo.".into());
    }
    let bytes = copy_files(&from, &to, proxy).map_err(explain)?;
    let exe = to.join(EXE);
    if portable {
        let note = "MELYX portátil.\r\n\r\nEste arquivo faz o app guardar logins e \
            configurações na pasta \"dados\", aqui do lado.\r\nNão compartilhe a pasta \
            \"dados\": ela tem as suas contas.\r\n";
        // O BOM faz qualquer editor abrir os acentos certos.
        fs::write(to.join(PORTABLE), format!("\u{feff}{note}")).map_err(explain)?;
    } else {
        for link in shortcuts() {
            let _ = shortcut(&link, &exe);
        }
        register(&to, bytes);
        // Se já iniciava com o Windows, passa a iniciar a cópia instalada.
        if autostart::is_on() {
            autostart::set_for(true, &exe);
        }
    }
    Ok(exe)
}

fn pick(owner: isize) -> Option<PathBuf> {
    com();
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        dialog.SetOptions(FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM).ok()?;
        let _ = dialog.SetTitle(&HSTRING::from("Onde colocar o MELYX portátil?"));
        dialog.Show(Some(HWND(owner as _))).ok()?;
        let raw = dialog.GetResult().ok()?.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let path = raw.to_string().ok().map(PathBuf::from);
        CoTaskMemFree(Some(raw.as_ptr().cast()));
        // Sempre numa pasta própria, para não misturar com outros arquivos.
        path.map(|p| {
            if p.file_name().is_some_and(|n| n.eq_ignore_ascii_case(NAME)) { p } else { p.join(NAME) }
        })
    }
}

pub fn run() {
    let event_loop = EventLoopBuilder::<Msg>::with_user_event().build();
    let window = WindowBuilder::new()
        .with_title("Instalar MELYX")
        .with_theme(Some(Theme::Dark))
        .with_visible(false)
        .with_maximizable(false)
        .with_window_icon(Icon::from_resource(ICON, Some(PhysicalSize::new(32, 32))).ok())
        .with_taskbar_icon(Icon::from_resource(ICON, Some(PhysicalSize::new(64, 64))).ok())
        .build(&event_loop)
        .expect("não foi possível criar a janela");
    let hwnd = window.hwnd();
    frame::remove_title_bar(hwnd as _);
    frame::center(hwnd as _, SIZE);

    let proxy = event_loop.create_proxy();
    let home = home().expect("AppData ausente");
    let mut context = WebContext::new(exe_dir().map(|dir| dir.join("web")));
    let fill = |size: PhysicalSize<u32>| Rect {
        position: tao::dpi::PhysicalPosition::new(0, 0).into(),
        size: size.into(),
    };
    let to_msg = event_loop.create_proxy();
    let ui = builder(&mut context)
        .with_custom_protocol("melyx".into(), |_, req: http::Request<Vec<u8>>| {
            serve(req.uri().path())
        })
        .with_url("melyx://localhost/install")
        .with_initialization_script(format!("window.home={}", json!(home)))
        .with_navigation_handler(|url| {
            url.starts_with("http://melyx.localhost/") || url.starts_with("melyx://localhost/")
        })
        .with_ipc_handler(ipc(to_msg, "melyx.localhost", Msg::Ui))
        .with_bounds(fill(window.inner_size()))
        .build_as_child(&window)
        .expect("não foi possível criar a tela");

    let mut portable: Option<PathBuf> = None;
    let mut busy = false;
    let mut installed: Option<PathBuf> = None;
    event_loop.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        let tell = |msg: Value| {
            let _ = ui.evaluate_script(&format!("window.melyx?.({msg})"));
        };
        match event {
            // No meio da gravação, fechar deixaria a instalação pela metade.
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } if !busy => {
                *flow = ControlFlow::Exit
            }
            Event::WindowEvent { event: WindowEvent::Resized(size), .. } => {
                let _ = ui.set_bounds(fill(size));
            }
            Event::WindowEvent { event: WindowEvent::Focused(true), .. } => drop(ui.focus()),
            Event::UserEvent(Msg::Close) => *flow = ControlFlow::Exit,
            Event::UserEvent(Msg::Tell(msg)) => tell(msg),
            Event::UserEvent(Msg::Picked(path)) => {
                tell(json!({ "ev": "picked", "path": path }));
                portable = Some(path);
            }
            Event::UserEvent(Msg::Installed(result)) => match result {
                Ok(exe) => {
                    installed = Some(exe);
                    tell(json!({ "ev": "done" }));
                }
                Err(text) => {
                    busy = false;
                    tell(json!({ "ev": "failed", "text": text }));
                }
            },
            Event::UserEvent(Msg::Ui(msg)) => match msg["app"].as_str().unwrap_or_default() {
                "painted" => {
                    window.set_visible(true);
                    window.set_focus();
                }
                "drag" => drop(window.drag_window()),
                "close" if !busy => *flow = ControlFlow::Exit,
                "pick" if !busy => {
                    let proxy = proxy.clone();
                    std::thread::spawn(move || {
                        if let Some(path) = pick(hwnd) {
                            let _ = proxy.send_event(Msg::Picked(path));
                        }
                    });
                }
                "install" if !busy => {
                    let is_portable = msg["portable"] == true;
                    let to = if is_portable { portable.clone() } else { Some(home.clone()) };
                    let Some(to) = to else { return };
                    busy = true;
                    let proxy = proxy.clone();
                    std::thread::spawn(move || {
                        let result = install(to, is_portable, &proxy);
                        let _ = proxy.send_event(Msg::Installed(result));
                    });
                }
                // A barra chegou ao fim na tela: abre o app e sai de cena.
                "launch" => {
                    let Some(exe) = installed.take() else { return };
                    let dir = exe.parent().map(Path::to_owned).unwrap_or_default();
                    let _ = Command::new(&exe).current_dir(dir).spawn();
                    unsafe { AllowSetForegroundWindow(ASFW_ANY) };
                    let proxy = proxy.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(500));
                        let _ = proxy.send_event(Msg::Close);
                    });
                }
                _ => {}
            },
            _ => {}
        }
    });
}

// ---------- Desinstalação ----------

fn ask(text: &str, kind: u32) -> bool {
    let (text, title) = (wide(text), wide(NAME));
    unsafe {
        MessageBoxW(null_mut(), text.as_ptr(), title.as_ptr(), kind | MB_SETFOREGROUND) == IDYES
    }
}

pub fn uninstall() {
    let (Some(dir), Some(home)) = (exe_dir(), home()) else { return };
    // Só apaga o que a instalação completa criou.
    if dir != home {
        ask("Esta cópia não foi instalada. Para removê-la, basta apagar a pasta dela.", MB_ICONINFORMATION);
        return;
    }
    if !ask("Remover o MELYX deste computador?", MB_YESNO | MB_ICONQUESTION) {
        return;
    }
    let forget = ask(
        "Apagar também os logins e as configurações do MELYX?\n\nEscolha \"Não\" se pretende instalar de novo.",
        MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2,
    );
    if !close_app() {
        ask("O MELYX está aberto e não fechou. Feche-o e tente de novo.", MB_ICONINFORMATION);
        return;
    }
    autostart::set_for(false, &dir.join(EXE));
    for link in shortcuts() {
        let _ = fs::remove_file(link);
    }
    unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide(UNINSTALL).as_ptr()) };
    if forget && let Some(local) = known(&FOLDERID_LocalAppData) {
        // O WebView2 leva um instante para soltar os arquivos.
        for _ in 0..20 {
            let data = local.join(NAME);
            if !data.exists() || fs::remove_dir_all(&data).is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(300));
        }
    }
    ask("O MELYX foi removido.", MB_ICONINFORMATION);
    // Um programa não apaga a si mesmo: o Windows termina logo depois que ele sai.
    // `rmdir` sem /s só remove a pasta se ela tiver ficado vazia.
    let script = format!(
        "/d /c \"ping -n 3 127.0.0.1 >nul & del /q \"{0}\\{1}\" \"{0}\\{2}\" & rmdir \"{0}\"\"",
        dir.display(), FILES[0], FILES[1],
    );
    let _ = Command::new("cmd.exe")
        .raw_arg(script)
        .current_dir(std::env::temp_dir())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
}

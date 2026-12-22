//! O arquivo único que as pessoas baixam. Leva o MELYX dentro, extrai para uma
//! pasta temporária, abre a tela de instalação e limpa tudo no fim.
#![windows_subsystem = "windows"]

use std::{env, fs, path::Path, process::Command, ptr::null_mut, thread::sleep, time::Duration};

use windows_sys::Win32::{
    System::Registry::{HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW},
    UI::{
        Shell::ShellExecuteW,
        WindowsAndMessaging::{
            IDYES, MB_ICONERROR, MB_ICONQUESTION, MB_YESNO, MessageBoxW, SW_SHOWNORMAL,
        },
    },
};

const FILES: [(&str, &[u8]); 2] = [
    ("MELYX.exe", include_bytes!(concat!(env!("MELYX_APP"), "/MELYX.exe"))),
    ("WebView2Loader.dll", include_bytes!(concat!(env!("MELYX_APP"), "/WebView2Loader.dll"))),
];
/// Página oficial da Microsoft com o instalador do WebView2.
const WEBVIEW2: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

fn say(text: &str, kind: u32) -> bool {
    let (text, title) = (wide(text), wide("Instalar MELYX"));
    unsafe { MessageBoxW(null_mut(), text.as_ptr(), title.as_ptr(), kind) == IDYES }
}

fn has_webview2() -> bool {
    const ID: &str = r"Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    let version = |root: HKEY, base: &str| {
        let mut text = [0u16; 64];
        let mut size = size_of_val(&text) as u32;
        let found = unsafe {
            RegGetValueW(
                root,
                wide(&format!(r"{base}\{ID}")).as_ptr(),
                wide("pv").as_ptr(),
                RRF_RT_REG_SZ,
                null_mut(),
                text.as_mut_ptr().cast(),
                &mut size,
            ) == 0
        };
        // Desinstalado, ele deixa a versão vazia ou zerada.
        found && text[0] != 0 && !String::from_utf16_lossy(&text).starts_with("0.0.0.0")
    };
    version(HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node")
        || version(HKEY_LOCAL_MACHINE, "SOFTWARE")
        || version(HKEY_CURRENT_USER, "Software")
}

fn extract(dir: &Path) -> std::io::Result<()> {
    fs::create_dir(dir)?;
    for (name, bytes) in FILES {
        fs::write(dir.join(name), bytes)?;
    }
    Ok(())
}

fn main() {
    if !has_webview2() {
        let open = say(
            "O MELYX precisa do WebView2, um componente gratuito da Microsoft que falta neste \
             computador.\n\nAbrir o download oficial? Depois de instalar, abra este instalador de novo.",
            MB_YESNO | MB_ICONQUESTION,
        );
        if open {
            let (op, url) = (wide("open"), wide(WEBVIEW2));
            unsafe {
                ShellExecuteW(null_mut(), op.as_ptr(), url.as_ptr(), null_mut(), null_mut(), SW_SHOWNORMAL)
            };
        }
        return;
    }
    let temp = env::temp_dir();
    let dir = temp.join(format!("melyx-instalador-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let opened = extract(&dir).and_then(|()| {
        Command::new(dir.join("MELYX.exe")).arg("--install").current_dir(&temp).status()
    });
    if let Err(e) = opened {
        say(&format!("Não deu para abrir o instalador ({e})."), MB_ICONERROR);
    }
    // O WebView2 leva um instante para soltar os arquivos temporários.
    for _ in 0..40 {
        if fs::remove_dir_all(&dir).is_ok() || !dir.exists() {
            break;
        }
        sleep(Duration::from_millis(500));
    }
}

//! Atualização automática pelas Releases do GitHub.
//!
//! O pacote baixado só é aceito com a assinatura da chave do projeto
//! (`update.pub`) e nunca volta para uma versão mais antiga. A troca dos
//! arquivos acontece quando o app abre, antes de qualquer tela.

use std::{
    fs, io,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::Command,
    ptr::{null, null_mut},
    time::Duration,
};

use ed25519_compact::{PublicKey, Signature};
use serde_json::Value;
use windows_sys::Win32::{
    Networking::WinHttp::{
        WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_FLAG_SECURE, WINHTTP_QUERY_FLAG_NUMBER,
        WINHTTP_QUERY_STATUS_CODE, WinHttpCloseHandle, WinHttpConnect, WinHttpOpen,
        WinHttpOpenRequest, WinHttpQueryHeaders, WinHttpReadData, WinHttpReceiveResponse,
        WinHttpSendRequest, WinHttpSetTimeouts,
    },
    System::Threading::CREATE_NO_WINDOW,
    UI::WindowsAndMessaging::{ASFW_ANY, AllowSetForegroundWindow},
};

use crate::{installer, wide};

const LATEST: &str = "https://api.github.com/repos/hyz-3/melyx-app/releases/latest";
const DOWNLOADS: &str = "https://github.com/hyz-3/melyx-app/releases/download/";
/// Nome do pacote em cada Release, criado por release.ps1.
const PACKAGE: &str = "melyx-update.bin";
const KEY: &[u8; 32] = include_bytes!("update.pub");
const MAX: usize = 64 << 20;
const FIRST: Duration = Duration::from_secs(20);
/// Ao ligar o PC, a internet pode demorar: tenta de novo antes de esperar horas.
const RETRY: Duration = Duration::from_secs(60);
const RETRIES: u32 = 15;
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);

type Version = [u32; 3];

fn version(text: &str) -> Option<Version> {
    let mut parts = text.trim().trim_start_matches('v').split('.').map(|p| p.parse().ok());
    let found = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(found)
}

fn current() -> Version {
    version(env!("CARGO_PKG_VERSION")).expect("versão inválida")
}

struct Package<'a> {
    version: Version,
    files: Vec<(&'static str, &'a [u8])>,
}

/// Assinatura (64 bytes) + cabeçalho em texto + arquivos em sequência.
fn open(data: &[u8]) -> Option<Package<'_>> {
    let (signature, body) = data.split_at_checked(64)?;
    PublicKey::new(*KEY).verify(body, &Signature::from_slice(signature).ok()?).ok()?;
    let end = body.windows(2).position(|w| w == b"\n\n")?;
    let mut lines = std::str::from_utf8(&body[..end]).ok()?.lines();
    if lines.next()? != "MELYX1" {
        return None;
    }
    let version = version(lines.next()?)?;
    let mut rest = &body[end + 2..];
    let mut files = Vec::new();
    // Só os arquivos do app, na ordem certa: um nome estranho recusa o pacote.
    for name in installer::FILES {
        let size = lines.next()?.strip_prefix(name)?.trim().parse().ok()?;
        let (file, after) = rest.split_at_checked(size)?;
        files.push((name, file));
        rest = after;
    }
    (rest.is_empty() && lines.next().is_none()).then_some(Package { version, files })
}

/// Pasta que pode ser atualizada: a instalada ou a portátil, nunca a de quem
/// está desenvolvendo.
fn target() -> Option<PathBuf> {
    let dir = installer::exe_dir()?;
    (installer::portable_dir().is_some() || installer::home() == Some(dir.clone())).then_some(dir)
}

fn package_file(data: &Path) -> PathBuf {
    data.join("atualizacao.bin")
}

fn swap(dir: &Path, files: &[(&str, &[u8])]) -> io::Result<()> {
    let path = |name: &str, end: &str| dir.join(format!("{name}{end}"));
    for (name, bytes) in files {
        fs::write(path(name, ".novo"), bytes)?;
    }
    let mut moved = Vec::new();
    let result = files.iter().try_for_each(|(name, _)| {
        let _ = fs::remove_file(path(name, ".antigo"));
        // O Windows deixa renomear um programa aberto, só não deixa apagar.
        fs::rename(path(name, ""), path(name, ".antigo"))?;
        moved.push(*name);
        fs::rename(path(name, ".novo"), path(name, ""))
    });
    if result.is_err() {
        for name in moved {
            let _ = fs::remove_file(path(name, ""));
            let _ = fs::rename(path(name, ".antigo"), path(name, ""));
        }
    }
    result
}

/// Ao abrir: se há uma versão baixada, troca os arquivos e abre a nova.
/// Devolve `true` quando este processo deve sair.
pub fn apply(data: &Path, args: &[String]) -> bool {
    let Some(dir) = target() else { return false };
    for name in installer::FILES {
        let _ = fs::remove_file(dir.join(format!("{name}.antigo")));
        let _ = fs::remove_file(dir.join(format!("{name}.novo")));
    }
    if args.iter().any(|a| a == "--updated") {
        installer::updated(&dir);
        return false;
    }
    let file = package_file(data);
    let Ok(bytes) = fs::read(&file) else { return false };
    // Uma tentativa por download: se algo falhar, a versão atual abre normalmente.
    let _ = fs::remove_file(&file);
    let Some(package) = open(&bytes).filter(|p| p.version > current()) else { return false };
    if swap(&dir, &package.files).is_err() {
        return false;
    }
    let opened = Command::new(dir.join(installer::EXE))
        .args(args.iter().filter(|a| !a.starts_with("--after=")))
        .arg(format!("--after={}", std::process::id()))
        .arg("--updated")
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    unsafe { AllowSetForegroundWindow(ASFW_ANY) };
    opened.is_ok()
}

/// O que a procura por versões novas conta para o app.
pub enum News {
    /// Consultou (ou desistiu): não há nada para esperar.
    Nothing,
    /// Baixando esta versão, em porcentagem.
    Loading(String, usize),
    /// Baixada e conferida, pronta para a próxima abertura.
    Ready(String),
}

/// Procura versões novas em segundo plano. Com `now`, procura já na abertura.
pub fn watch(data: PathBuf, now: bool, tell: impl Fn(News) + Send + 'static) {
    let Some(dir) = target() else { return tell(News::Nothing) };
    std::thread::spawn(move || {
        // Os testes usam um servidor local; a assinatura vale do mesmo jeito.
        let test = std::env::var("MELYX_UPDATE_TEST").ok().filter(|u| u.starts_with("http://127.0.0.1:"));
        if !now {
            std::thread::sleep(if test.is_some() { Duration::from_secs(1) } else { FIRST });
        }
        // Sem permissão para trocar os arquivos, não adianta baixar.
        let probe = dir.join("teste.novo");
        if fs::write(&probe, b"").is_err() {
            return tell(News::Nothing);
        }
        let _ = fs::remove_file(probe);
        let mut newest = current();
        let mut failed = 0;
        loop {
            let found = download(newest, test.as_deref(), &tell);
            failed = if found.is_none() { failed + 1 } else { 0 };
            let mut news = News::Nothing;
            if let Some(Some((version, bytes))) = found {
                let (file, part) = (package_file(&data), data.join("atualizacao.parte"));
                if fs::write(&part, bytes).and_then(|()| fs::rename(&part, &file)).is_ok() {
                    newest = version;
                    news = News::Ready(name(version));
                }
            }
            tell(news);
            if failed > RETRIES {
                failed = 0;
            }
            std::thread::sleep(if failed > 0 { RETRY } else { EVERY });
        }
    });
}

fn name(version: Version) -> String {
    version.map(|n| n.to_string()).join(".")
}

/// `None`: não deu para consultar. `Some(None)`: não há nada mais novo.
fn download(newest: Version, test: Option<&str>, tell: &dyn Fn(News)) -> Option<Option<(Version, Vec<u8>)>> {
    let release: Value = serde_json::from_slice(&get(test.unwrap_or(LATEST), 1 << 20, &|_| ())?).ok()?;
    let offered = version(release["tag_name"].as_str()?)?;
    if offered <= newest {
        return Some(None);
    }
    let asset = release["assets"].as_array()?.iter().find(|a| a["name"] == PACKAGE)?;
    let url = asset["browser_download_url"].as_str()?;
    if test.is_none() && !url.starts_with(DOWNLOADS) {
        return None;
    }
    let size = asset["size"].as_u64().unwrap_or(0).max(1) as usize;
    let shown = std::cell::Cell::new(usize::MAX);
    let progress = |got: usize| {
        let pct = (got * 100 / size).min(100);
        if shown.replace(pct) != pct {
            tell(News::Loading(name(offered), pct));
        }
    };
    progress(0);
    let bytes = get(url, MAX, &progress)?;
    let version = open(&bytes)?.version;
    Some((version > newest).then_some((version, bytes)))
}
/// Fecha a conexão do Windows ao sair de cena.
struct Handle(*mut core::ffi::c_void);

impl Handle {
    fn new(raw: *mut core::ffi::c_void) -> Option<Self> {
        (!raw.is_null()).then_some(Self(raw))
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        unsafe { WinHttpCloseHandle(self.0) };
    }
}

/// Baixa um endereço inteiro, usando o proxy configurado no Windows.
fn get(url: &str, max: usize, progress: &dyn Fn(usize)) -> Option<Vec<u8>> {
    let (scheme, rest) = url.split_once("://")?;
    let (host, path) = rest.split_once('/')?;
    let secure = scheme == "https";
    let (host, port) = match host.split_once(':') {
        Some((host, port)) => (host, port.parse().ok()?),
        None => (host, if secure { 443 } else { 80 }),
    };
    unsafe {
        let session = Handle::new(WinHttpOpen(
            wide("MELYX").as_ptr(),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            null(),
            null(),
            0,
        ))?;
        WinHttpSetTimeouts(session.0, 15_000, 15_000, 30_000, 30_000);
        let connection = Handle::new(WinHttpConnect(session.0, wide(host).as_ptr(), port, 0))?;
        let request = Handle::new(WinHttpOpenRequest(
            connection.0,
            wide("GET").as_ptr(),
            wide(&format!("/{path}")).as_ptr(),
            null(),
            null(),
            null(),
            if secure { WINHTTP_FLAG_SECURE } else { 0 },
        ))?;
        if WinHttpSendRequest(request.0, null(), 0, null(), 0, 0, 0) == 0
            || WinHttpReceiveResponse(request.0, null_mut()) == 0
        {
            return None;
        }
        let (mut status, mut size) = (0u32, 4u32);
        WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            null(),
            (&raw mut status).cast(),
            &mut size,
            null_mut(),
        );
        if status != 200 {
            return None;
        }
        let mut body = Vec::new();
        let mut buffer = vec![0u8; 64 * 1024];
        loop {
            let mut n = 0;
            if WinHttpReadData(request.0, buffer.as_mut_ptr().cast(), buffer.len() as u32, &mut n) == 0 {
                return None;
            }
            if n == 0 {
                return Some(body);
            }
            body.extend_from_slice(&buffer[..n as usize]);
            progress(body.len());
            if body.len() > max {
                return None;
            }
        }
    }
}

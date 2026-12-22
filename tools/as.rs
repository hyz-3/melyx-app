// Substituto do `as.exe` (montador GNU), que o dlltool do Rust precisa mas que
// não vem na instalação. Repassa o assembly ao montador embutido no rustc.
// Assim a variante GNU compila sem MinGW nem Visual Studio.
use std::{env, fs, process::Command};

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let o = args.iter().position(|a| a == "-o").expect("falta -o");
    let out = &args[o + 1];
    let input = args
        .iter()
        .enumerate()
        .find(|(i, a)| *i != o + 1 && !a.starts_with('-'))
        .expect("falta o arquivo de entrada")
        .1;
    let asm = fs::read_to_string(input).expect("não foi possível ler o assembly");
    let src = format!("{out}.rs");
    let code = format!("#![no_std]\ncore::arch::global_asm!({asm:?}, options(raw, att_syntax));\n");
    fs::write(&src, code).expect("não foi possível gravar o arquivo temporário");
    let status = Command::new(env::var("AS_RUSTC").expect("defina AS_RUSTC"))
        .args(["--edition=2024", "--crate-type=lib", "--crate-name=stub", "--emit=obj"])
        .args(["-Ccodegen-units=1", "-o", out, &src])
        .status()
        .expect("não foi possível executar o rustc");
    let _ = fs::remove_file(&src);
    std::process::exit(status.code().unwrap_or(1));
}

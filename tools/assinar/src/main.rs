//! Cria a chave do projeto e assina os pacotes de atualização (veja src/update.rs).
//!
//!   assinar chave   <arquivo da chave> <arquivo público>
//!   assinar pacote  <arquivo da chave> <arquivo público> <versão> <pasta do app> <saída>

use std::{env, error::Error, fs, io::Write};

use ed25519_compact::{KeyPair, Noise, Seed};

const FILES: [&str; 2] = ["MELYX.exe", "WebView2Loader.dll"];

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<String> = env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        ["chave", key, public] => {
            let seed = Seed::generate();
            // Nunca substitui uma chave: perder a antiga pararia as atualizações.
            fs::File::create_new(key)?.write_all(&*seed)?;
            fs::write(public, *KeyPair::from_seed(seed).pk)?;
        }
        ["pacote", key, public, version, app, out] => {
            let pair = KeyPair::from_seed(Seed::from_slice(&fs::read(key)?)?);
            if fs::read(public)? != *pair.pk {
                return Err("esta chave não é a do projeto".into());
            }
            let files = FILES.map(|name| (name, fs::read(format!("{app}/{name}"))));
            let mut head = format!("MELYX1\n{version}\n");
            let mut bytes = Vec::new();
            for (name, file) in files {
                let file = file?;
                head += &format!("{name} {}\n", file.len());
                bytes.extend(file);
            }
            let body = [head.as_bytes(), b"\n", &bytes].concat();
            let signature = pair.sk.sign(&body, Some(Noise::generate()));
            fs::write(out, [&signature[..], &body].concat())?;
        }
        _ => return Err("uso: assinar chave|pacote ...".into()),
    }
    Ok(())
}

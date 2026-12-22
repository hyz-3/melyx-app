# Compila o MELYX e deixa o resultado em .\app
$ErrorActionPreference = 'Stop'
$cargoBin = "$env:USERPROFILE\.cargo\bin"
$sysroot = & "$cargoBin\rustc.exe" --print sysroot

# Pasta curta, para nao passar do limite de 260 caracteres do Windows.
if (-not $env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR = "$env:TEMP\melyx" }
$tools = "$env:CARGO_TARGET_DIR\tools"
New-Item -ItemType Directory -Force $tools, "$PSScriptRoot\app" | Out-Null

# O dlltool do Rust precisa de um "as.exe"; veja tools\as.rs.
& "$sysroot\bin\rustc.exe" --edition 2024 -O "$PSScriptRoot\tools\as.rs" -o "$tools\as.exe"
if ($LASTEXITCODE) { exit 1 }
$env:AS_RUSTC = "$sysroot\bin\rustc.exe"
# O dlltool procura o as.exe na propria pasta, por isso a copia.
Copy-Item "$sysroot\lib\rustlib\x86_64-pc-windows-gnu\bin\self-contained\dlltool.exe" $tools -Force
$env:PATH = "$cargoBin;$tools;$env:PATH"

# Tira do programa os caminhos deste computador.
$env:CARGO_ENCODED_RUSTFLAGS = @("--remap-path-prefix=$env:USERPROFILE=~", "--remap-path-prefix=$PSScriptRoot=melyx") -join [char]0x1f

& "$cargoBin\cargo.exe" build --release --manifest-path "$PSScriptRoot\Cargo.toml"
if ($LASTEXITCODE) { exit 1 }

$staged = "$tools\MELYX.exe"
Copy-Item "$env:CARGO_TARGET_DIR\release\melyx.exe" $staged -Force
& "$PSScriptRoot\tools\set-icon.ps1" -Exe $staged -Ico "$PSScriptRoot\icon.ico"
Copy-Item $staged "$PSScriptRoot\app" -Force
$loader = Get-ChildItem "$env:CARGO_TARGET_DIR\release" -Recurse -Filter WebView2Loader.dll |
    Where-Object { $_.Directory.Name -eq 'x64' } | Select-Object -First 1
Copy-Item $loader.FullName "$PSScriptRoot\app" -Force
# O instalador leva os dois arquivos acima dentro dele.
$env:MELYX_APP = "$PSScriptRoot\app"
& "$cargoBin\cargo.exe" build --release --manifest-path "$PSScriptRoot\setup\Cargo.toml"
if ($LASTEXITCODE) { exit 1 }
$setup = "$tools\MELYX-Instalador.exe"
Copy-Item "$env:CARGO_TARGET_DIR\release\melyx-setup.exe" $setup -Force
& "$PSScriptRoot\tools\set-icon.ps1" -Exe $setup -Ico "$PSScriptRoot\icon.ico"
Copy-Item $setup $PSScriptRoot -Force
Get-ChildItem "$PSScriptRoot\app", $setup | Select-Object Name, Length

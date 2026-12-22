# Prepara uma versao para o GitHub: compila, assina e deixa tudo em .\release\vX.Y.Z
#   .\release.ps1 1.1.1
param([Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Versao,
      [string]$Chave = "$([Environment]::GetFolderPath('MyDocuments'))\MELYX chave de assinatura\melyx.key")
$ErrorActionPreference = 'Stop'
if (-not (Test-Path $Chave)) { throw "Chave de assinatura nao encontrada: $Chave" }

$utf8 = New-Object Text.UTF8Encoding $false
foreach ($toml in "$PSScriptRoot\Cargo.toml", "$PSScriptRoot\setup\Cargo.toml") {
    $text = [IO.File]::ReadAllText($toml)
    [IO.File]::WriteAllText($toml, ([regex]'(?m)^version = ".*"').Replace($text, "version = `"$Versao`"", 1), $utf8)
}
& powershell -NoProfile -ExecutionPolicy Bypass -File "$PSScriptRoot\build.ps1"
if ($LASTEXITCODE) { throw 'A compilacao falhou.' }

if (-not $env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR = "$env:TEMP\melyx" }
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:CARGO_TARGET_DIR\tools;$env:PATH"
$env:AS_RUSTC = "$(rustc --print sysroot)\bin\rustc.exe"
$out = "$PSScriptRoot\release\v$Versao"
New-Item -ItemType Directory -Force $out | Out-Null
cargo run --release --quiet --manifest-path "$PSScriptRoot\tools\assinar\Cargo.toml" -- pacote $Chave "$PSScriptRoot\src\update.pub" $Versao "$PSScriptRoot\app" "$out\melyx-update.bin"
if ($LASTEXITCODE) { throw 'A assinatura falhou.' }
Copy-Item "$PSScriptRoot\MELYX-Instalador.exe" $out -Force
Get-ChildItem $out | Select-Object Name, Length
"Crie a Release com a tag v$Versao e anexe esses dois arquivos."
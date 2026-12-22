# Grava o icon.ico dentro do .exe (recurso 1), sem precisar do windres.
param([string]$Exe, [string]$Ico)
$ErrorActionPreference = 'Stop'
$k = Add-Type -PassThru -Name Res -Namespace Ico -MemberDefinition @"
[DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr BeginUpdateResourceW(string f, bool del);
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool UpdateResourceW(IntPtr h, IntPtr type, IntPtr name, ushort lang, byte[] data, uint n);
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool EndUpdateResourceW(IntPtr h, bool discard);
"@
$b = [IO.File]::ReadAllBytes($Ico)
$n = [BitConverter]::ToUInt16($b, 4)
$group = New-Object Collections.Generic.List[byte]
$group.AddRange([byte[]]$b[0..5])
$h = $k::BeginUpdateResourceW($Exe, $false)
if ($h -eq [IntPtr]::Zero) { throw 'BeginUpdateResource falhou' }
for ($i = 0; $i -lt $n; $i++) {
    $e = 6 + 16 * $i
    $len = [BitConverter]::ToUInt32($b, $e + 8)
    $data = New-Object byte[] $len
    [Array]::Copy($b, [BitConverter]::ToUInt32($b, $e + 12), $data, 0, $len)
    if (-not $k::UpdateResourceW($h, [IntPtr]3, [IntPtr]($i + 1), 0, $data, $len)) { throw 'UpdateResource falhou' }
    $group.AddRange([byte[]]$b[$e..($e + 11)])
    $group.AddRange([BitConverter]::GetBytes([uint16]($i + 1)))
}
$g = $group.ToArray()
if (-not $k::UpdateResourceW($h, [IntPtr]14, [IntPtr]1, 0, $g, $g.Length)) { throw 'UpdateResource falhou' }
if (-not $k::EndUpdateResourceW($h, $false)) { throw 'EndUpdateResource falhou' }

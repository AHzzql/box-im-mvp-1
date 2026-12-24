$ErrorActionPreference = 'Stop'
$file = Join-Path (Split-Path -Parent $PSScriptRoot) '.env'
if (Test-Path -LiteralPath $file) { return }

$keys = 'BOXIM_DB_PASSWORD', 'BOXIM_DB_ROOT_PASSWORD', 'BOXIM_STORAGE_PASSWORD', 'BOXIM_ACCESS_SECRET', 'BOXIM_REFRESH_SECRET'
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try {
    $lines = foreach ($key in $keys) {
        $bytes = New-Object byte[] 32
        $rng.GetBytes($bytes)
        $key + '=' + [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
    }
    [IO.File]::WriteAllLines($file, [string[]]$lines, [Text.UTF8Encoding]::new($false))
} finally {
    $rng.Dispose()
}

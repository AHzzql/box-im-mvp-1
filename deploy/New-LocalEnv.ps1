$ErrorActionPreference = 'Stop'
$file = Join-Path (Split-Path -Parent $PSScriptRoot) '.env'
$keys = 'BOXIM_DB_PASSWORD', 'BOXIM_DB_ROOT_PASSWORD', 'BOXIM_ACCESS_SECRET', 'BOXIM_REFRESH_SECRET', 'BOXIM_STORAGE_PASSWORD', 'BOXIM_LOCAL_PASSWORD'
if (Test-Path -LiteralPath $file) {
    $keys = @('BOXIM_LOCAL_PASSWORD') | Where-Object {
        -not (Select-String -LiteralPath $file -Pattern ('^' + $_ + '=') -Quiet)
    }
    if (-not $keys) { return }
    if ([IO.File]::ReadAllText($file) -match '[^\r\n]\z') {
        [IO.File]::AppendAllText($file, [Environment]::NewLine)
    }
}
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try {
    $lines = foreach ($key in $keys) {
        $bytes = New-Object byte[] 32
        $rng.GetBytes($bytes)
        $key + '=' + [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
    }
    [IO.File]::AppendAllLines($file, [string[]]$lines, [Text.UTF8Encoding]::new($false))
} finally {
    $rng.Dispose()
}

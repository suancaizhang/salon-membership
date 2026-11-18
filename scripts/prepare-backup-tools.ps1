$ErrorActionPreference = 'Stop'
$projectPath = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$toolPath = Join-Path $projectPath '.tools/pg-backup'
New-Item -ItemType Directory -Path $toolPath -Force | Out-Null
$zipPath = Join-Path $toolPath 'postgresql.zip'
$downloadUrl = 'https://get.enterprisedb.com/postgresql/postgresql-18.6-5-windows-x64-binaries.zip'
if (!(Test-Path -LiteralPath $zipPath)) {
    & curl.exe -L --fail --retry 2 --output $zipPath $downloadUrl
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL backup tool download failed' }
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($zipPath)
try {
    $binPath = Join-Path $toolPath 'bin'
    New-Item -ItemType Directory -Path $binPath -Force | Out-Null
    foreach ($entry in $archive.Entries) {
        if ($entry.FullName -match '^pgsql/bin/([^/]+\.dll|pg_dump\.exe|pg_restore\.exe)$') {
            $targetPath = Join-Path $binPath ([IO.Path]::GetFileName($entry.FullName))
            if (!(Test-Path -LiteralPath $targetPath)) { [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $targetPath) }
        }
    }
    $stream = [IO.File]::OpenRead($zipPath)
    $hasher = [Security.Cryptography.SHA256]::Create()
    try { $hash = [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
    finally { $stream.Dispose(); $hasher.Dispose() }
    @{url=$downloadUrl;sha256=$hash;downloadedAt=(Get-Date).ToUniversalTime().ToString('o')} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $toolPath 'source.json') -Encoding utf8
} finally { $archive.Dispose() }
& (Join-Path $binPath 'pg_dump.exe') --version
if ($LASTEXITCODE -ne 0) { throw 'pg_dump verification failed' }
& (Join-Path $binPath 'pg_restore.exe') --version
if ($LASTEXITCODE -ne 0) { throw 'pg_restore verification failed' }

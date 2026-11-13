param([Parameter(Mandatory = $true)][string]$SourceDirectory)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$destination = Join-Path $projectRoot 'node_modules/@embedded-postgres/windows-x64/native/bin'
if (-not (Test-Path -LiteralPath $destination)) { throw 'Run pnpm install first.' }
foreach ($name in @('msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140_1.dll', 'msvcp140_2.dll', 'msvcp140_atomic_wait.dll', 'msvcp140_codecvt_ids.dll', 'concrt140.dll')) {
  $sourceFile = Join-Path $SourceDirectory $name
  if (-not (Test-Path -LiteralPath $sourceFile)) {
    if ($name -eq 'msvcp140.dll' -or $name -eq 'vcruntime140.dll') { throw "Missing runtime: $name" }
    continue
  }
  $signature = Get-AuthenticodeSignature -LiteralPath $sourceFile
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'Microsoft Corporation') { throw "Not a valid Microsoft-signed runtime: $name" }
  Copy-Item -LiteralPath $sourceFile -Destination (Join-Path $destination $name)
}
Write-Output 'Copied verified VC++ runtime into the project PostgreSQL bin directory. System runtime unchanged.'

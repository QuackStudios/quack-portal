[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ArchiveDirectory,
    [Parameter(Mandatory)][string]$RecoveryIdentity
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$directory = (Get-Item -LiteralPath $ArchiveDirectory).FullName
$identity = (Get-Item -LiteralPath $RecoveryIdentity).FullName
if ($identity.StartsWith($directory.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Keep the private identity outside the backup download folder.'
}

$expected = [ordered]@{
    'quack-production-2026-12-01T07-54-58Z.dump.age'        = '2672022743b6cfcef4ee66b822e55416e7403ea20ea2684ff9bd093ef5b0cff4'
    'production-worker-2026-12-01T07-50-23Z.jsonc.age'      = '017ee1469af075811d6ae2aa5a2b6737801f78648aaefa0383f2e8736c4d6a5c'
    'production-db-2026-12-01T07-50-23Z.json.age'           = '205833a4dacd13fc7c05483ff8d04dd1b449a3cf2213c41c4347eae514a02513'
    'production-machine-keys-2026-12-01T07-50-23Z.json.age' = 'f2d99f55c7b4dbf64a04017738f99e2a7d37a1a2728b6d6561f0362d96d6295c'
}
$files = @($expected.Keys)
foreach ($name in $files) {
    $file = Join-Path $directory $name
    if (!(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected[$name]) {
        throw "Missing file or SHA-256 mismatch for $name."
    }
}
'All four Drive downloads match the recorded SHA-256 values.'

if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
    throw 'Use 64-bit PowerShell on a Windows x64 computer for this portable drill.'
}
$cache = Join-Path $env:LOCALAPPDATA 'QuackPortal\Tools'
[void][IO.Directory]::CreateDirectory($cache)

function Install-VerifiedPortableTool {
    param([string]$Url, [string]$Hash, [string]$ExtractPath, [string]$Executable)
    $zip = Join-Path $cache ([IO.Path]::GetFileName($Url))
    $destination = Join-Path $cache $ExtractPath
    $tool = Join-Path $destination $Executable
    if (!(Test-Path -LiteralPath $zip) -or (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $Hash) {
        Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $zip
    }
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $Hash) {
        throw 'A portable tool download did not match the expected SHA-256.'
    }
    if (!(Test-Path -LiteralPath $tool)) {
        [void][IO.Directory]::CreateDirectory($destination)
        & tar.exe -xf $zip -C $destination
        if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $tool)) {
            throw 'Could not extract the portable tool.'
        }
    }
    return $tool
}

$ageUrl = 'https://github.com/FiloSottile/age/releases/download/v1.3.2/age-v1.3.2-windows-amd64.zip'
$ageHash = 'f48d8f8f9ebe903ab5027ed067652f2cc1db94bc206976430133b905dcd8e8c7'
$age = Install-VerifiedPortableTool $ageUrl $ageHash 'age-v1.3.2' 'age\age.exe'

$pgUrl = 'https://get.enterprisedb.com/postgresql/postgresql-17.12-2-windows-x64-binaries.zip'
$pgHash = '520c8c6f19abb3b31fa83ec5e486e2f769eedd7593d94e60a7cda8a5bfb4df91'
$pg = Install-VerifiedPortableTool $pgUrl $pgHash 'recovery-pg17' 'pgsql\bin\pg_restore.exe'

function Read-RecoveryBundle([string]$Name) {
    $encrypted = Join-Path $directory $Name
    $text = @(& $age --decrypt --identity $identity $encrypted)
    if ($LASTEXITCODE -ne 0 -or !$text.Count) { throw "Could not decrypt $Name." }
    try { return ($text -join [Environment]::NewLine) | ConvertFrom-Json -ErrorAction Stop }
    catch { throw "The encrypted bundle $Name did not contain valid JSON." }
}

$worker = Read-RecoveryBundle $files[1]
$db = Read-RecoveryBundle $files[2]
$keys = Read-RecoveryBundle $files[3]
$requiredKeys = @('AUDIT_INGEST_KEY', 'GOOGLE_TOKEN_KEY', 'INGESTION_MASTER_KEY', 'AUDIT_REQUEST_KEY', 'CRM_TOKEN_KEY', 'AUDIT_MAKE_KEY')
if ($worker.name -ne 'quack-portal-production' -or
    $worker.vars.PORTAL_ORIGIN -ne 'https://portal.quackstudios.com.au' -or
    $worker.vars.SUPABASE_URL -ne 'https://ccvpyrzcckjvrfiamoxy.supabase.co' -or
    $worker.hyperdrive[0].binding -ne 'QUACK_DB' -or
    $worker.hyperdrive[0].id -notmatch '^[0-9a-f]{32}$') {
    throw 'The recovered Worker configuration did not match production.'
}
if ($db.ownerPassword -notmatch '^[0-9a-f]{64}$' -or $db.runtimePassword -notmatch '^[0-9a-f]{64}$' -or
    $db.ownerPassword -ceq $db.runtimePassword -or @($requiredKeys | Where-Object { $keys.$_ -notmatch '^[0-9a-f]{64}$' }).Count) {
    throw 'A production database credential or machine key was missing or invalid.'
}
Remove-Variable keys, db, worker
'Worker configuration, both database credentials and all six machine keys decrypted and passed the recovery checks.'

$restore = @{
    PortableArchive = Join-Path $directory $files[0]
    RecoveryIdentity = $identity
    PostgresTools = Split-Path -Parent $pg
    AgeExecutable = $age
}
& (Join-Path $PSScriptRoot 'production-restore-drill.ps1') @restore
'Independent recovery passed without the original computer, Windows DPAPI or a hosted database.'

[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$ArchivePath,
    [string]$ConfigurationPath,
    [switch]$IncludeRecoveryKeys,
    [switch]$ApplyRetention
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$vault = Join-Path $env:LOCALAPPDATA 'QuackPortal'
if (!$ConfigurationPath) { $ConfigurationPath = Join-Path $vault 'offsite-backup.json' }
$config = Get-Content -LiteralPath $ConfigurationPath -Raw | ConvertFrom-Json
if ($config.recipient -notmatch '^age1[ac-hj-np-z02-9]{58}$' -or
    $config.destination -notmatch '^[A-Za-z]:\\' -or
    !(Test-Path -LiteralPath $config.destination -PathType Container)) {
    throw 'Set the public age recipient and approved private sync folder in offsite-backup.json.'
}
$destination = (Resolve-Path -LiteralPath $config.destination).Path
$age = Join-Path $vault 'Tools\age-v1.3.2\age\age.exe'

function Write-AgeArchive([byte[]]$Bytes, [string]$Name) {
    $scratch = Join-Path $vault ("age-export-{0}.part" -f [Guid]::NewGuid().ToString('N'))
    $target = Join-Path $destination $Name
    $pending = "$target.$PID.part"
    if (Test-Path -LiteralPath $target) { return }
    if (!$PSCmdlet.ShouldProcess($target, 'Export an age-encrypted production backup file')) { return }

    try {
        $start = [Diagnostics.ProcessStartInfo]::new()
        $start.FileName = $age
        $start.Arguments = "--encrypt --recipient $($config.recipient) --output `"$scratch`""
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $start.RedirectStandardInput = $true
        $start.RedirectStandardError = $true
        $process = [Diagnostics.Process]::Start($start)
        try {
            $stderr = $process.StandardError.ReadToEndAsync()
            try { $process.StandardInput.BaseStream.Write($Bytes, 0, $Bytes.Length) }
            finally { $process.StandardInput.Close() }
            $process.WaitForExit()
            [void]$stderr.GetAwaiter().GetResult()
            if ($process.ExitCode -ne 0) {
                throw "age encryption failed with exit code $($process.ExitCode)."
            }
        } finally { $process.Dispose() }
        # The Drive folder may be mounted on a volume different from the vault.
        [IO.File]::Copy($scratch, $pending)
        [IO.File]::Move($pending, $target)
    } finally {
        foreach ($file in @($scratch, $pending)) {
            if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
        }
    }
}

$localBackups = Join-Path $vault 'Backups'
if (!$ArchivePath) {
    $ArchivePath = Get-ChildItem -LiteralPath $localBackups -Filter 'quack-production-*.dump.dpapi' -File |
        Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1 -ExpandProperty FullName
}
$archive = Get-Item -LiteralPath $ArchivePath
if ($archive.DirectoryName -ne $localBackups -or
    $archive.Name -notmatch '^quack-production-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.dump\.dpapi$') {
    throw 'Select an existing production backup from the local protected backup directory.'
}
$data = [Security.Cryptography.ProtectedData]::Unprotect(
    [IO.File]::ReadAllBytes($archive.FullName), $null, 'CurrentUser')
try {
    Write-AgeArchive $data ($archive.Name -replace '\.dpapi$', '.age')
} finally { [Array]::Clear($data, 0, $data.Length) }

if ($IncludeRecoveryKeys) {
    $stamp = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH-mm-ssZ')
    foreach ($label in @('production-machine-keys', 'production-db')) {
        $secure = ConvertTo-SecureString ((Get-Content -LiteralPath (Join-Path $vault "$label.dpapi") -Raw).Trim())
        $bytes = [Text.Encoding]::UTF8.GetBytes(([Net.NetworkCredential]::new('', $secure)).Password)
        try { Write-AgeArchive $bytes ("$label-$stamp.json.age") }
        finally { [Array]::Clear($bytes, 0, $bytes.Length) }
    }
    $configPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'wrangler.production.jsonc'
    $workerConfig = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
    if ($workerConfig.name -ne 'quack-portal-production' -or
        $workerConfig.vars.PORTAL_ORIGIN -ne 'https://portal.quackstudios.com.au') {
        throw 'Production Worker configuration did not match the expected target.'
    }
    Write-AgeArchive ([IO.File]::ReadAllBytes($configPath)) "production-worker-$stamp.jsonc.age"
}

if ($ApplyRetention -or $config.retentionEnabled -eq $true) {
    $zone = [TimeZoneInfo]::FindSystemTimeZoneById('E. Australia Standard Time')
    $backupFiles = @(Get-ChildItem -LiteralPath $destination -File -Filter 'quack-production-*.dump.age' |
        Where-Object { $_.Name -match '^quack-production-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.dump\.age$' } |
        Sort-Object Name -Descending | ForEach-Object {
            $utc = [DateTime]::ParseExact($_.Name.Substring(17, 20), 'yyyy-MM-ddTHH-mm-ssZ',
                [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal).ToUniversalTime()
            $day = [TimeZoneInfo]::ConvertTimeFromUtc($utc, $zone).Date
            $monday = $day.AddDays(-(([int]$day.DayOfWeek + 6) % 7))
            [pscustomobject]@{ File = $_; Day = $day; Week = $monday; Month = $day.ToString('yyyy-MM') }
        })
    $retained = [Collections.Generic.HashSet[string]]::new()
    foreach ($tier in @(@{Group='Day'; Count=7}, @{Group='Week'; Count=4}, @{Group='Month'; Count=3})) {
        $covered = [Collections.Generic.HashSet[string]]::new()
        $places = $tier.Count
        foreach ($backup in $backupFiles) {
            if ($retained.Contains($backup.File.Name)) { [void]$covered.Add([string]$backup.($tier.Group)) }
        }
        foreach ($backup in $backupFiles) {
            if ($places -eq 0) { break }
            if ($covered.Add([string]$backup.($tier.Group))) {
                [void]$retained.Add($backup.File.Name)
                $places--
            }
        }
    }
    foreach ($backup in $backupFiles) {
        if ($backupFiles.Count -gt 14 -and !$retained.Contains($backup.File.Name) -and
            $PSCmdlet.ShouldProcess($backup.File.FullName, 'Prune an expired encrypted production database backup')) {
            Remove-Item -LiteralPath $backup.File.FullName
        }
    }
}
Write-Output 'Encrypted production exports written to the configured folder.'

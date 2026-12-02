[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security

$project = 'ccvpyrzcckjvrfiamoxy'
$vault = Join-Path $env:LOCALAPPDATA 'QuackPortal'
$destination = Join-Path $vault 'Backups'
$tools = Join-Path $vault 'Tools\pgsql\bin'
$ca = Join-Path (Split-Path -Parent $PSScriptRoot) 'prod-ca-2021.crt'
$handoff = Join-Path $vault 'production-db.dpapi'
$protected = ConvertTo-SecureString ((Get-Content -LiteralPath $handoff -Raw).Trim())
$secrets = ([System.Net.NetworkCredential]::new('', $protected)).Password | ConvertFrom-Json

if ($secrets.ownerPassword -notmatch '^[a-f0-9]{64}$' -or !(Test-Path -LiteralPath $ca)) {
    throw 'The production owner credential or TLS CA is unavailable.'
}

$start = [System.Diagnostics.ProcessStartInfo]::new()
$start.FileName = Join-Path $tools 'pg_dump.exe'
$start.Arguments = '--format=custom --schema=quack --schema=quack_migrations --schema=auth --no-owner --no-password'
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.EnvironmentVariables['PGHOST'] = 'aws-0-ap-southeast-2.pooler.supabase.com'
$start.EnvironmentVariables['PGPORT'] = '5432'
$start.EnvironmentVariables['PGDATABASE'] = 'postgres'
$start.EnvironmentVariables['PGUSER'] = "postgres.$project"
$start.EnvironmentVariables['PGPASSWORD'] = $secrets.ownerPassword
$start.EnvironmentVariables['PGSSLMODE'] = 'verify-full'
$start.EnvironmentVariables['PGSSLROOTCERT'] = $ca
$start.EnvironmentVariables['PGCONNECT_TIMEOUT'] = '15'
if ($start.EnvironmentVariables.ContainsKey('PGOPTIONS')) { $start.EnvironmentVariables.Remove('PGOPTIONS') }

$archive = [IO.MemoryStream]::new()
$dump = $null
$temp = $null
try {
    $dump = [Diagnostics.Process]::Start($start)
    $diagnostics = $dump.StandardError.ReadToEndAsync()
    $dump.StandardOutput.BaseStream.CopyTo($archive)
    $dump.WaitForExit()
    if ($dump.ExitCode -ne 0 -or $archive.Length -lt 100) {
        $lines = ($diagnostics.GetAwaiter().GetResult() -split '\r?\n' | Where-Object { $_ -like 'pg_dump: error:*' })
        $summary = if ($lines -match 'server version') { ' Verify the PostgreSQL client version.' } else { '' }
        throw "Production pg_dump exited with status $($dump.ExitCode).$summary"
    }
    $bytes = $archive.ToArray()
    $ciphertext = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, 'CurrentUser')
    [void][IO.Directory]::CreateDirectory($destination)
    $stamp = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH-mm-ssZ')
    $target = Join-Path $destination "quack-production-$stamp.dump.dpapi"
    $temp = "$target.$PID.part"
    [IO.File]::WriteAllBytes($temp, $ciphertext)
    [IO.File]::Move($temp, $target)
    Write-Output ("Encrypted production backup saved as {0} ({1} bytes)." -f (Split-Path -Leaf $target), $ciphertext.Length)
} finally {
    if ($temp -and (Test-Path -LiteralPath $temp)) { Remove-Item -LiteralPath $temp }
    if ($bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }
    $buffer = $archive.GetBuffer()
    [Array]::Clear($buffer, 0, $buffer.Length)
    $archive.Dispose()
    if ($dump) { $dump.Dispose() }
}

if (Test-Path -LiteralPath (Join-Path $vault 'offsite-backup.json')) {
    & (Join-Path $PSScriptRoot 'production-backup-offsite.ps1') -ArchivePath $target
}

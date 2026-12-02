[CmdletBinding()]
param(
  [string]$PortableArchive,
  [string]$RecoveryIdentity,
  [string]$PostgresTools,
  [string]$AgeExecutable
)

$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$local=Join-Path $env:LOCALAPPDATA 'QuackPortal'
$bin=$PostgresTools
if (!$bin) {
  $bin=Join-Path $local 'Tools\pgsql\bin'
  if (!(Test-Path -LiteralPath (Join-Path $bin 'pg_restore.exe'))) {
    $bin=Split-Path -Parent (Get-Command pg_restore.exe -ErrorAction Stop).Source
  }
}
if ($PortableArchive) {
  $portable=(Get-Item -LiteralPath $PortableArchive).FullName
  $identity=(Get-Item -LiteralPath $RecoveryIdentity).FullName
  if ($portable -notlike '*.dump.age') { throw 'Select an encrypted production .dump.age archive.' }
  if (!$AgeExecutable) {
    $AgeExecutable=Join-Path $local 'Tools\age-v1.3.2\age\age.exe'
    if (!(Test-Path -LiteralPath $AgeExecutable)) {
      $AgeExecutable=(Get-Command age.exe -ErrorAction Stop).Source
    }
  }
} else {
  if ($RecoveryIdentity) { throw 'Supply PortableArchive together with RecoveryIdentity.' }
  $backup=Get-ChildItem -LiteralPath (Join-Path $local 'Backups') -File -Filter 'quack-production-*.dump.dpapi' | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
  if (!$backup) { throw 'No production archive' }
}

function Read-PortableArchive {
  $settings=[Diagnostics.ProcessStartInfo]::new()
  $settings.FileName=$AgeExecutable
  $settings.Arguments="--decrypt --identity `"$identity`" `"$portable`""
  $settings.UseShellExecute=$false
  $settings.CreateNoWindow=$true
  $settings.RedirectStandardOutput=$true
  $settings.RedirectStandardError=$true
  $buffer=[IO.MemoryStream]::new()
  $child=$null
  try {
    $child=[Diagnostics.Process]::Start($settings)
    $stderr=$child.StandardError.ReadToEndAsync()
    $child.StandardOutput.BaseStream.CopyTo($buffer)
    $child.WaitForExit()
    [void]$stderr.GetAwaiter().GetResult()
    if ($child.ExitCode -ne 0 -or $buffer.Length -lt 100) { throw 'Portable backup decryption failed.' }
    return ,$buffer.ToArray()
  } finally {
    if ($child) { $child.Dispose() }
    [Array]::Clear($buffer.GetBuffer(),0,$buffer.Capacity)
    $buffer.Dispose()
  }
}
$root=[IO.Path]::GetFullPath((Join-Path $local ('RestoreDrill-'+[Guid]::NewGuid().ToString('N'))))
[void][IO.Directory]::CreateDirectory($root)
$data=Join-Path $root 'data'
$pwPath=Join-Path $root 'pw.txt'
$log=Join-Path $root 'postgres.log'
$pw=[Guid]::NewGuid().ToString('N')+[Guid]::NewGuid().ToString('N')
$listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$listener.Start();$port=$listener.LocalEndpoint.Port;$listener.Stop()
$priorPassword=$env:PGPASSWORD
$priorSslMode=$env:PGSSLMODE
$started=$false
$archive=$null
$proc=$null
$clock=[Diagnostics.Stopwatch]::StartNew()
try {
  [IO.File]::WriteAllText($pwPath,$pw)
  $init=& (Join-Path $bin 'initdb.exe') -D $data -U postgres -A scram-sha-256 "--pwfile=$pwPath" -E UTF8
  if($LASTEXITCODE -ne 0){throw 'Local PostgreSQL init failed'}
  Remove-Item -LiteralPath $pwPath
  $start=Start-Process -FilePath (Join-Path $bin 'pg_ctl.exe') -ArgumentList @('-D',('"'+$data+'"'),'-l',('"'+$log+'"'),'-o',('"-p '+$port+' -h 127.0.0.1"'),'-w','start') -WindowStyle Hidden -PassThru
  if(!$start.WaitForExit(20000) -or $start.ExitCode -ne 0){throw 'Local PostgreSQL start failed'}
  $started=$true
  $env:PGPASSWORD=$pw
  $env:PGSSLMODE='disable'
  function Query([string]$sql){
    $result=$sql | & (Join-Path $bin 'psql.exe') -h 127.0.0.1 -p $port -U postgres -d postgres -X -At --set=ON_ERROR_STOP=1
    if($LASTEXITCODE -ne 0){throw 'Local verification SQL failed'}
    return $result
  }
  $roles=@('anon','authenticated','authenticator','service_role','dashboard_user','supabase_admin','supabase_read_only_user','supabase_auth_admin','supabase_storage_admin','supabase_replication_admin','supabase_functions_admin','quack_runtime','quack_login')
  $roles | ForEach-Object { [void](Query "create role $_ noinherit") }
  [void](Query "grant quack_runtime to quack_login; create schema extensions; create extension pgcrypto with schema extensions; create extension ""uuid-ossp"" with schema extensions;")
  $archive=if ($portable) { ,(Read-PortableArchive) } else {
    ,([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($backup.FullName),$null,'CurrentUser'))
  }
  $s=[Diagnostics.ProcessStartInfo]::new()
  $s.FileName=Join-Path $bin 'pg_restore.exe'
  $s.Arguments="-h 127.0.0.1 -p $port -U postgres -d postgres --no-owner --single-transaction --exit-on-error --no-password"
  $s.UseShellExecute=$false
  $s.CreateNoWindow=$true
  $s.RedirectStandardInput=$true
  $s.RedirectStandardError=$true
  $proc=[Diagnostics.Process]::Start($s)
  $warnings=$proc.StandardError.ReadToEndAsync()
  try { $proc.StandardInput.BaseStream.Write($archive,0,$archive.Length) } finally { $proc.StandardInput.Close() }
  $proc.WaitForExit()
  if($proc.ExitCode -ne 0){
    $lines=$warnings.Result -split '\r?\n' | Where-Object { $_ -like 'pg_restore: error:*' } | Select-Object -First 2
    throw ('Restore failed ' + ($lines -join ' '))
  }
  $summary=Query @'
select json_build_object(
 'migrations',(select count(*) from quack_migrations.applied),
 'verified_agency_admins',(select count(*) from auth.users u join quack.agency_roles r on r.user_id=u.id where r.role='agency_admin' and u.email_confirmed_at is not null),
 'quack_workspace',(select count(*) from quack.organisations where name='Quack Studios'),
 'crm_mapping',(select count(*) from quack.crm_connections c join quack.organisations o on o.id=c.org_id
   where o.name='Quack Studios' and c.audit_mapping is not null),
 'private_image_rls',(select relrowsecurity from pg_class where oid='quack.website_audit_images'::regclass),
 'private_images',(select count(*) from quack.website_audit_images)
);
'@
  $access=Query "set role quack_runtime; select count(*) from quack.organisations; reset role;"
  $parsed=$summary|ConvertFrom-Json
  if ($parsed.migrations -lt 22 -or $parsed.verified_agency_admins -lt 1 -or
      $parsed.quack_workspace -ne 1 -or $parsed.crm_mapping -ne 1 -or
      !$parsed.private_image_rls -or ($access -notcontains '0')) {
    throw 'Restore checks failed'
  }
  $summary
  "Unscoped runtime denied. Restore drill completed in $([int]$clock.Elapsed.TotalSeconds) seconds."
} finally {
  if($proc){$proc.Dispose()}
  if($archive){[Array]::Clear($archive,0,$archive.Length)}
  if($started){& (Join-Path $bin 'pg_ctl.exe') -D $data -m fast -w stop | Out-Null}
  $env:PGPASSWORD=$priorPassword
  $env:PGSSLMODE=$priorSslMode
  if($root.StartsWith([IO.Path]::GetFullPath($local)+'\RestoreDrill-',[StringComparison]::OrdinalIgnoreCase)-and (Test-Path -LiteralPath $root)){Remove-Item -LiteralPath $root -Recurse -Force}
}

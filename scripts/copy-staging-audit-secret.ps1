param(
    [Parameter(Mandatory)]
    [ValidateSet('AUDIT_REQUEST_KEY', 'AUDIT_MAKE_KEY', 'Clear')]
    [string]$Key
)

$ErrorActionPreference = 'Stop'
$clipboard = [Windows.ApplicationModel.DataTransfer.Clipboard, Windows.ApplicationModel.DataTransfer, ContentType=WindowsRuntime]

if ($Key -eq 'Clear') {
    $clipboard::Clear()
    Write-Host 'Clipboard cleared.'
    return
}

Push-Location (Join-Path $PSScriptRoot '..')
try {
    $readSecret = @'
import { readLocalEnv } from './scripts/hosted-dev-config.mjs';
const values = await readLocalEnv('.env.audit-staging');
const value = values[process.argv[2]];
if (!/^[0-9a-f]{64}$/i.test(value ?? '')) process.exit(1);
process.stdout.write(value);
'@
    $secret = $readSecret | node --input-type=module - $Key
    if ($LASTEXITCODE -ne 0 -or $secret -cnotmatch '\A[0-9a-fA-F]{64}\z') {
        throw 'The requested staging key is missing or invalid.'
    }

    $content = [Windows.ApplicationModel.DataTransfer.DataPackage, Windows.ApplicationModel.DataTransfer, ContentType=WindowsRuntime]::new()
    $options = [Windows.ApplicationModel.DataTransfer.ClipboardContentOptions, Windows.ApplicationModel.DataTransfer, ContentType=WindowsRuntime]::new()
    $options.IsAllowedInHistory = $false
    $options.IsRoamable = $false
    if ($Key -eq 'AUDIT_MAKE_KEY') { $secret = 'Bearer ' + $secret }
    $content.SetText($secret)
    if (!$clipboard::SetContentWithOptions($content, $options)) { throw 'Run this script from your Windows desktop session.' }
    $clipboard::Flush()
    Write-Host "$Key copied. Paste it into its staging secret field, then clear the clipboard."
} finally {
    Pop-Location
}

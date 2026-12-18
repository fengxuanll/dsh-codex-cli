# Run manually from a terminal. DSH opens its own authenticated Web page.
param(
  [Parameter(Mandatory)] [string] $Build,
  [Parameter(Mandatory)] [string] $Lab,
  [string] $Runtime = $env:DSH_NODE_EXECUTABLE,
  [switch] $NoOpen
)
$ErrorActionPreference = 'Stop'
if (!$Runtime) { $Runtime = (Get-Command node.exe).Source }
$root = (Resolve-Path -LiteralPath $Build).Path
$base = (Resolve-Path -LiteralPath $Lab).Path
$bundle = Join-Path $base 'node_modules\@local\dsh-codex-cli'
$entry = Join-Path $root 'lib\bin.js'
$patch = Join-Path $bundle 'cordis.patch.yml'
foreach ($file in $entry, $patch, $Runtime) {
  if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing: $file" }
}
$labHome = Join-Path $base 'codex-web-manual'
$marker = Join-Path $labHome '.codex-test-profile'
if (!(Test-Path -LiteralPath $labHome)) {
  New-Item -ItemType Directory -Path $labHome | Out-Null
  New-Item -ItemType File -Path $marker | Out-Null
} elseif (!(Test-Path -LiteralPath $marker -PathType Leaf)) { throw 'Not a Codex test profile' }
$start = [System.Diagnostics.ProcessStartInfo]::new($Runtime)
$start.UseShellExecute = $false
$start.WorkingDirectory = $labHome
$start.Environment['ELECTRON_RUN_AS_NODE'] = '1'
$start.Environment['DSH_HOME'] = $labHome
$start.Environment['DSH_INSTALL_DIR'] = $root
$start.Environment['DSH_PROFILE'] = 'web'
$start.Environment['DSH_PROFILE_DIR'] = Join-Path $labHome 'profiles\web'
foreach ($key in 'DSH_SESSION_ID','DSH_WEB_URL') { [void]$start.Environment.Remove($key) }
foreach ($arg in $entry,'web','--patch',$patch,'--host','127.0.0.1','--port','0') { $start.ArgumentList.Add($arg) }
if ($NoOpen) { $start.ArgumentList.Add('--no-open') }
$server = [System.Diagnostics.Process]::Start($start)
try { $server.WaitForExit(); if ($server.ExitCode) { throw "DSH exit $($server.ExitCode)" } }
finally { if (!$server.HasExited) { $server.Kill($true) }; $server.Dispose() }

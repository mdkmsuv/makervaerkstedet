param([switch]$SchoolNetwork)
$ErrorActionPreference = 'Stop'
$laserRoot = Split-Path -Parent $PSScriptRoot
$laserRuntime = Join-Path $laserRoot '.runtime'
New-Item -ItemType Directory -Force -Path $laserRuntime | Out-Null
$laserSource = Join-Path $laserRoot 'system'
if (-not (Test-Path -LiteralPath (Join-Path $laserSource 'app\laser_server.py') -PathType Leaf)) {
    throw 'Laserkøen mangler i system\app.'
}
$laserStudentBind = if ($SchoolNetwork) { '0.0.0.0' } else { '127.0.0.1' }
$laserExisting = Get-NetTCPConnection -State Listen -LocalPort 8766,8767 -ErrorAction SilentlyContinue
if ($laserExisting) {
    Write-Host 'En tjeneste bruger allerede port 8766 eller 8767. Den er ikke blevet genstartet.'
} else {
    $laserPython = Join-Path $laserRoot '.venv\Scripts\python.exe'
    if (-not (Test-Path -LiteralPath $laserPython -PathType Leaf)) {
        $laserPython = (Get-Command python -ErrorAction Stop).Source
    }
    # Keep the existing development queue when running the relocated module.
    $laserData = Join-Path $laserRoot 'data\laser'
    $laserArguments = @('-m','app.laser_server','--host',$laserStudentBind,'--data',('"' + $laserData + '"'))
    $laserProcess = Start-Process -FilePath $laserPython -ArgumentList $laserArguments -WorkingDirectory $laserSource -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $laserRuntime 'laser-server.log') -RedirectStandardError (Join-Path $laserRuntime 'laser-server-error.log')
    $laserProcess.Id | Set-Content -LiteralPath (Join-Path $laserRuntime 'laser-server.pid')
    Write-Host 'Laserkøen starter. Port 8766 modtager opgaver fra elevernes laserværksted.'
}
Write-Host 'Se opgaverne i skolens lærerpanel under Laser, når køen er tilsluttet serveren.'

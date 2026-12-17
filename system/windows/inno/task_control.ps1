[CmdletBinding()]
param([Parameter(Mandatory=$true)][ValidateSet('Inspect','PreflightUpdate','Stop','Restore','ConfigureSimple','RestoreSimple','Hold')][string]$Action,
      [Parameter(Mandatory=$true)][string]$Journal, [string]$PackageRoot)
$ErrorActionPreference='Stop'
$expected=[IO.Path]::GetFullPath((Join-Path $env:ProgramFiles 'ElevhubServer'))
$journalRoot=[IO.Path]::GetFullPath((Join-Path $env:ProgramData 'ElevhubServer\installer-updates'))
$Journal=[IO.Path]::GetFullPath($Journal)
if(-not $Journal.StartsWith($journalRoot+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Journal outside installer root'}
if($Action -in @('ConfigureSimple','RestoreSimple')){
 $configPath=Join-Path $env:ProgramData 'ElevhubServer\konfiguration.json'
 $config=Get-Content -LiteralPath $configPath -Raw -Encoding UTF8|ConvertFrom-Json
 $acl=Get-Acl -LiteralPath $configPath
 $saved=Join-Path $Journal 'simple-mode-before.json'
 if($Action -eq 'ConfigureSimple'){
  if(Test-Path -LiteralPath $saved){throw 'Simple-mode transaction already exists'}
  $present=$config.PSObject.Properties.Name -contains 'simple_updates'
  @{present=$present;value=$(if($present){$config.simple_updates}else{$null})}|ConvertTo-Json -Depth 32|Set-Content -LiteralPath $saved -Encoding UTF8
  $template=Get-Content -LiteralPath (Join-Path $PackageRoot 'hub\konfiguration.windows.json') -Raw -Encoding UTF8|ConvertFrom-Json
  if($null -eq $template.simple_updates -or $template.simple_updates.repository -ne 'mdkmsuv/makervaerkstedet'){throw 'Complete simple mode required'}
  . (Join-Path $PackageRoot 'server\public-apt-cache-acl.ps1')
  Set-PublicAptCacheAcl (Join-Path $env:ProgramData 'ElevhubServer')
  if($present){
   # Existing local catalog/bindings are identity/configuration; retain them.
   $template.simple_updates.device_bindings=$config.simple_updates.device_bindings
   $template.simple_updates.catalog=$config.simple_updates.catalog
  }
  $config|Add-Member -NotePropertyName simple_updates -NotePropertyValue $template.simple_updates -Force
 }else{
  if(-not(Test-Path -LiteralPath $saved)){exit 0}
  $before=Get-Content -LiteralPath $saved -Raw -Encoding UTF8|ConvertFrom-Json
  if($before.present){$config|Add-Member -NotePropertyName simple_updates -NotePropertyValue $before.value -Force}
  else{$config.PSObject.Properties.Remove('simple_updates')}
 }
 $temporary=$configPath+'.installer-'+[Guid]::NewGuid().ToString('N')
 $bytes=[Text.UTF8Encoding]::new($false).GetBytes(($config|ConvertTo-Json -Depth 64))
 $file=[IO.File]::Open($temporary,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$file.Write($bytes,0,$bytes.Length);$file.Flush($true)}finally{$file.Dispose()}
 Set-Acl -LiteralPath $temporary -AclObject $acl
 Move-Item -LiteralPath $temporary -Destination $configPath -Force
 Set-Acl -LiteralPath $configPath -AclObject $acl
 . (Join-Path $PackageRoot 'server\server-update-lifecycle.ps1')
 if($Action -eq 'ConfigureSimple'){
  Enable-ServerUpdateBridge -Journal $Journal
 }else{
  Restore-ServerUpdateBridge -Journal $Journal -FallbackHelper (Join-Path $PackageRoot 'server\server-update.ps1')
 }
 exit 0
}

if($Action -eq 'Restore' -and -not(Test-Path -LiteralPath (Join-Path $Journal 'task-state.json'))){exit 0}

function Resolve-TaskPrincipalSid([string]$Identity) {
 try {
  if($Identity -match '^S-\d-') { return ([Security.Principal.SecurityIdentifier]::new($Identity)).Value }
  return ([Security.Principal.NTAccount]::new($Identity)).Translate([Security.Principal.SecurityIdentifier]).Value
 } catch { throw 'Task identity could not be resolved to a Windows SID' }
}
# Windows omits Settings/Enabled from the exported XML while a task is enabled
# and writes <Enabled>false</Enabled> once it is disabled. Compare the task
# definition without that one element, and without insignificant whitespace,
# so that our own Disable does not look like a foreign change.
function Get-TaskConfiguration([string]$Xml){
 $document=[xml]$Xml
 foreach($node in @($document.SelectNodes("/*[local-name()='Task']/*[local-name()='Settings']/*[local-name()='Enabled']"))){[void]$node.ParentNode.RemoveChild($node)}
 return $document.OuterXml
}

function Assert-InstallationOwnerProtected([string]$Path){
 $cursor=[IO.Path]::GetFullPath($Path)
 while($cursor){
  if((Test-Path -LiteralPath $cursor) -and ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Linked installation owner path refused'}
  $parent=Split-Path $cursor -Parent;if($parent -eq $cursor){break};$cursor=$parent
 }
 $acl=Get-Acl -LiteralPath $Path
 $trusted=@('S-1-5-18','S-1-5-32-544','S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
 if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted){throw 'Untrusted installation owner file owner'}
 $write=[Security.AccessControl.FileSystemRights]'Write,Delete,ChangePermissions,TakeOwnership,DeleteSubdirectoriesAndFiles'
 foreach($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  if($ace.AccessControlType -eq 'Allow' -and -not ($ace.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -and ($ace.FileSystemRights -band $write) -and $ace.IdentityReference.Value -notin $trusted){throw 'Installation owner metadata is writable by an untrusted principal'}
 }
}
function Get-TaskDefinitionSha256([string]$Xml){
 $algorithm=[Security.Cryptography.SHA256]::Create()
 try{return [BitConverter]::ToString($algorithm.ComputeHash([Text.Encoding]::UTF8.GetBytes((Get-TaskConfiguration $Xml)))).Replace('-','').ToLowerInvariant()}finally{$algorithm.Dispose()}
}

$ownerPath=Join-Path $env:ProgramData 'ElevhubServer\installation-owner.json'
Assert-InstallationOwnerProtected $ownerPath
$owner=Get-Content -LiteralPath $ownerPath -Raw -Encoding UTF8|ConvertFrom-Json
$config=Get-Content -LiteralPath (Join-Path $env:ProgramData 'ElevhubServer\konfiguration.json') -Raw -Encoding UTF8|ConvertFrom-Json
$task=Get-ScheduledTask -TaskName 'ElevhubServer' -TaskPath '\'
if(@($task.Actions).Count -ne 1 -or [IO.Path]::GetFullPath([string]$task.Actions[0].Execute) -ine (Join-Path $expected 'runtime\python.exe')){throw 'Server task does not own expected interpreter; generation/custom layout requires explicit migration'}
if((Resolve-TaskPrincipalSid $task.Principal.UserId) -ne 'S-1-5-19'){throw 'Unexpected server task identity'}
$expectedArguments='-B "{0}" --package-root "{1}" --data-root "{2}" --role-ip "{3}" --teacher-port "{4}" --teacher-address "{5}"' -f (Join-Path $expected 'server\bootstrap.py'),$expected,(Join-Path $env:ProgramData 'ElevhubServer'),$config.elev_adresse,$config.laerer_port,$config.laerer_adresse
if($task.Description -cne "ElevhubServer owner=$($owner.ownerId)" -or [IO.Path]::GetFullPath([string]$task.Actions[0].WorkingDirectory) -ine $expected -or [string]$task.Actions[0].Arguments -cne $expectedArguments){throw 'Task ownership/action changed; stop refused'}
$owned=@($task)
$enrollment=Get-ScheduledTask -TaskName 'ElevhubSchoolEnrollment' -TaskPath '\' -ErrorAction SilentlyContinue
if($enrollment){
 $argsExpected='-B "{0}" serve --data-root "{1}"' -f (Join-Path $expected 'deployment\school-setup\enrollment.py'),(Join-Path $env:ProgramData 'ElevhubServer')
 $argvMatches=([string]$enrollment.Actions[0].Arguments -ceq $argsExpected)
 if(@($enrollment.Actions).Count -ne 1 -or (Resolve-TaskPrincipalSid $enrollment.Principal.UserId) -ne 'S-1-5-18' -or
    $enrollment.Description -cne 'Elevhub skole-enrollment' -or [IO.Path]::GetFullPath([string]$enrollment.Actions[0].Execute) -ine (Join-Path $expected 'runtime\python.exe') -or
    [IO.Path]::GetFullPath([string]$enrollment.Actions[0].WorkingDirectory) -ine $expected -or -not $argvMatches){throw 'Tilmeldingsopgaven matcher ikke installationen. Kontrollér opgaven og genoptag skoleopsætningen med Setup-School.ps1 -Resume før opdatering.'}
 $owned+=,$enrollment
}

if($owner.adoptedPrinterLights){
 $lights=Get-ScheduledTask -TaskName 'Printvaerksted-Kameralys' -TaskPath '\' -ErrorAction Stop
 $argsLights='-B -m app.light_service --data "'+(Join-Path $env:ProgramData 'ElevhubServer\printvaerksted')+'"'
 if(@($lights.Actions).Count -ne 1 -or (Resolve-TaskPrincipalSid $lights.Principal.UserId) -ne 'S-1-5-18' -or
    $lights.Description -cne ('Makervaerkstedet printer lights owner='+$owner.ownerId) -or [IO.Path]::GetFullPath($lights.Actions[0].Execute) -ine (Join-Path $expected 'runtime\python.exe') -or
    [IO.Path]::GetFullPath($lights.Actions[0].WorkingDirectory) -ine $expected -or $lights.Actions[0].Arguments -cne $argsLights){throw 'Owned printer light task changed'}
 $owned+=,$lights
}

# Adoption is explicit protected operator intent, never discovery by task name.
if($owner.PSObject.Properties.Name -ccontains 'adoptedAuxiliaryTasks'){
 $bindings=$owner.adoptedAuxiliaryTasks
 if($bindings -isnot [System.Array] -or $bindings.Count -gt 2){throw 'Invalid auxiliary task adoption list'}
 $roles=@{'ElevhubServer-PublicPrintHttp'='public-print-http';'ElevhubServer-TeacherPrintHttps'='teacher-print-https'}
 $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
 $auxiliary=@()
 foreach($binding in $bindings){
  if($binding -isnot [pscustomobject] -or ((@($binding.PSObject.Properties.Name|Sort-Object) -join ',') -cne 'definition_sha256,task_name') -or
     $binding.task_name -isnot [string] -or $binding.task_name -cnotin @('ElevhubServer-PublicPrintHttp','ElevhubServer-TeacherPrintHttps') -or
     $binding.definition_sha256 -isnot [string] -or $binding.definition_sha256 -cnotmatch '^[a-f0-9]{64}$' -or -not $seen.Add($binding.task_name)){throw 'Invalid auxiliary task adoption entry'}
  $item=Get-ScheduledTask -TaskName $binding.task_name -TaskPath '\' -ErrorAction Stop
  if($null -eq $item -or @($item).Count -ne 1 -or $item.TaskName -cne $binding.task_name -or @($item.Actions).Count -ne 1){throw 'Adopted auxiliary task is missing or ambiguous'}
  $cwd=Join-Path (Join-Path $env:ProgramData 'ElevhubServer') $roles[$binding.task_name]
  if([string]$item.Actions[0].Execute -ine (Join-Path $expected 'runtime\python.exe') -or
     [string]$item.Actions[0].WorkingDirectory -ine $cwd -or
     (Resolve-TaskPrincipalSid $item.Principal.UserId) -notin @('S-1-5-19','S-1-5-18')){throw 'Adopted auxiliary task action, role directory or principal changed'}
  $xml=Export-ScheduledTask -TaskName $binding.task_name -TaskPath '\'
  if((Get-TaskDefinitionSha256 $xml) -cne $binding.definition_sha256){throw 'Adopted auxiliary task definition changed'}
  $auxiliary+=,$item
 }
 $owned+=@($auxiliary)
}

if($Action -eq 'PreflightUpdate'){
 $resumeHint='Kør skoleopsætningen igen med Setup-School.ps1 -Resume og de samme skolevalg, før du opdaterer.'
 $schoolPath=Join-Path $env:ProgramData 'ElevhubServer\school.json'
 try{$school=Get-Content -LiteralPath $schoolPath -Raw -Encoding UTF8|ConvertFrom-Json}catch{throw "Skoleopsætningen er ufuldstændig: school.json mangler eller kan ikke læses. $resumeHint"}
 if($null -eq $school -or $school -isnot [pscustomobject] -or $school.schemaVersion -ne 1 -or
    [string]::IsNullOrWhiteSpace([string]$school.school_name) -or $school.role -notin @('vm','makerspace') -or
    [string]::IsNullOrWhiteSpace([string]$school.admin_public_key) -or $school.server -cne $config.elev_adresse){
  throw "Skoleopsætningen er ufuldstændig: school.json er ugyldig. $resumeHint"
 }
 if(-not $enrollment){throw "Skoleopsætningen er ufuldstændig: tilmeldingsopgaven mangler. $resumeHint"}
 $receiptPath=Join-Path $env:ProgramData 'ElevhubServer\school-setup-state.json'
 if(Test-Path -LiteralPath $receiptPath){
  try{$receipt=Get-Content -LiteralPath $receiptPath -Raw -Encoding UTF8|ConvertFrom-Json}catch{throw "Skoleopsætningens kvittering er ugyldig. $resumeHint"}
  if($null -eq $receipt -or $receipt -isnot [pscustomobject] -or $receipt.schemaVersion -ne 1 -or
     $receipt.product -cne 'ElevhubSchoolSetup' -or $receipt.ownerId -cne $owner.ownerId -or $receipt.state -cne 'complete' -or
     $receipt.settings -isnot [pscustomobject] -or $receipt.settings.school_name -cne $school.school_name -or
     $receipt.settings.role -cne $school.role -or $receipt.settings.server -cne $school.server){
   throw "Skoleopsætningen er ikke færdig, eller dens kvittering matcher ikke installationen. $resumeHint"
  }
 }else{
  # Older releases have no completion receipt. Read their actual public
  # exports and shortcuts; another school's dated export is not evidence.
  $publicDir=Join-Path $env:Public 'Documents\Elevvaerkstedet'
  $caPath=Join-Path $env:ProgramData 'ElevhubServer\security\ca.crt'
  try{$caIdentity=((Get-Content -LiteralPath $caPath -Raw -Encoding ASCII) -replace '\s','')}catch{throw "Skolens offentlige CA mangler. $resumeHint"}
  if($caIdentity -notmatch '^-----BEGINCERTIFICATE-----.+-----ENDCERTIFICATE-----$'){throw "Skolens offentlige CA er ugyldig. $resumeHint"}
  $schoolKey=(@(([string]$school.admin_public_key).Trim() -split '\s+')[0..1] -join ' ')
  $hasSchoolConnection=$false; $hasLaserConnection=$false
  $remoteLaser=($school.remote_laser_station -eq $true)
  foreach($file in @(Get-ChildItem -LiteralPath $publicDir -Filter '*connection*.json' -File -ErrorAction SilentlyContinue)){
   if(($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){continue}
   try{$connection=Get-Content -LiteralPath $file.FullName -Raw -Encoding UTF8|ConvertFrom-Json}catch{continue}
   if($null -eq $connection -or $connection.schemaVersion -ne 1 -or $connection.school_name -cne $school.school_name -or
      (([string]$connection.caCertificatePem) -replace '\s','') -cne $caIdentity){continue}
   if($file.Name -like 'school-connection*.json' -and $connection.kind -ceq 'elevhub-school-connection' -and
      $connection.server -ceq $school.server -and $connection.enrollment_port -eq 8774 -and $connection.admin_public_key -ceq $schoolKey){$hasSchoolConnection=$true}
   if($remoteLaser -and $file.Name -like 'laser-station-connection*.json' -and $connection.kind -ceq 'makervaerkstedet-laserstation-connection' -and
      $connection.server_url -ceq ('https://{0}:{1}' -f $school.server,$config.laerer_port) -and
      $connection.machine -ceq $school.laser_machine -and $connection.station_id -ceq $school.laser_station_id){$hasLaserConnection=$true}
  }
  if(-not $hasSchoolConnection -or ($remoteLaser -and -not $hasLaserConnection)){throw "Skoleopsætningen mangler en offentlig forbindelsesfil, der matcher skolens CA og adresse. $resumeHint"}
  try{
   $shell=New-Object -ComObject WScript.Shell
   function Assert-SchoolShortcut([string]$Path,[string]$Target,[string]$Arguments,[string[]]$WorkingDirectories=@($expected)){
    if(-not(Test-Path -LiteralPath $Path -PathType Leaf)){throw "Genvejen mangler: $Path"}
    $link=$shell.CreateShortcut($Path)
    if([string]$link.TargetPath -ine $Target -or [string]$link.Arguments -cne $Arguments -or [string]$link.WorkingDirectory -notin $WorkingDirectories){throw "Genvejen matcher ikke skoleopsætningen: $Path"}
   }
   $desktop=Join-Path $env:Public 'Desktop'
   $schoolStartDirectories=@($expected,[Environment]::SystemDirectory)
   Assert-SchoolShortcut (Join-Path $desktop 'Elevhub skoleopsætning.lnk') (Join-Path $expected 'deployment\school-setup\Start.cmd') '' $schoolStartDirectories
   Assert-SchoolShortcut (Join-Path $desktop 'Elevhub skoleadmin.lnk') (Join-Path $expected 'deployment\school-setup\Manage-School.cmd') '' $schoolStartDirectories
   Assert-SchoolShortcut (Join-Path $desktop 'Makerværkstedet.lnk') (Join-Path $expected 'deployment\school-setup\Open-ControlPanel.cmd') ('-Port {0} -Address {1}' -f $config.laerer_port,$config.laerer_adresse) $schoolStartDirectories
   if($school.role -eq 'makerspace'){
    $localConfig=Join-Path $env:ProgramData 'ElevhubServer\laserstation\laser-installation.json'
    $station=Get-Content -LiteralPath $localConfig -Raw -Encoding UTF8|ConvertFrom-Json
    $backendPort=if($school.PSObject.Properties.Name -contains 'teacher_backend_port'){$school.teacher_backend_port}else{8767}
    if($station.role -cne 'Station' -or $station.server -cne ('http://127.0.0.1:'+$backendPort) -or
       $station.machine -notin @('fbb2','fhexa1') -or ($station.port -isnot [int] -and $station.port -isnot [long]) -or
       $station.port -lt 1024 -or $station.port -gt 65535){throw 'Den lokale laserstation matcher ikke skoleopsætningen.'}
    $laserArgs='-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -ConfigPath "{1}" -Root "{2}"' -f (Join-Path $expected 'deployment\school-setup\Start-LaserStation.ps1'),$localConfig,$expected
    $powershell=(Get-Command powershell.exe -ErrorAction Stop).Source
    Assert-SchoolShortcut (Join-Path $desktop 'Elevhub Laserstation.lnk') $powershell ($laserArgs+' -OpenBrowser')
    Assert-SchoolShortcut (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\Startup\Elevhub Laserstation.lnk') $powershell $laserArgs
   }
  }catch{throw "Skoleopsætningens genveje eller lokale laserstation er ufuldstændige: $($_.Exception.Message) $resumeHint"}
 }
 # Read only: no task disable/stop/export, queue changes, journal or process kill.
 # Root commands are the validated task actions above. Their runtime children
 # belong to the same controlled tree; anything else under runtime must close.
 $processes=@(Get-CimInstance Win32_Process)
 $controlled=@{}
 foreach($item in $owned){
  $execute=[string]$item.Actions[0].Execute
  $arguments=[string]$item.Actions[0].Arguments
  foreach($process in $processes){
   if([string]$process.ExecutablePath -ine $execute){continue}
   $command=[string]$process.CommandLine
   if($command -ceq ('"'+$execute+'" '+$arguments) -or $command -ceq ($execute+' '+$arguments)){
    $controlled[[string]$process.ProcessId]=$true
   }
  }
 }
 do{
  $added=$false
  foreach($process in $processes){
   $pidKey=[string]$process.ProcessId
   if(-not $controlled.ContainsKey($pidKey) -and $controlled.ContainsKey([string]$process.ParentProcessId)){
    $controlled[$pidKey]=$true; $added=$true
   }
  }
 }while($added)
 $runtimeRoot=(Join-Path $expected 'runtime\')
 $stationConfig=Join-Path $env:ProgramData 'ElevhubServer\laserstation\laser-installation.json'
 $stationCommand='(?:^|\s)-m\s+app\.laser_station\s+--config\s+(?:"'+[regex]::Escape($stationConfig)+'"|'+[regex]::Escape($stationConfig)+')(?:\s|$)'
 foreach($process in $processes){
  $exe=[string]$process.ExecutablePath
  if(-not $exe.StartsWith($runtimeRoot,[StringComparison]::OrdinalIgnoreCase) -or $controlled.ContainsKey([string]$process.ProcessId)){continue}
  if($exe -ieq (Join-Path $expected 'runtime\python.exe') -and [string]$process.CommandLine -match $stationCommand){
   throw 'Luk laserstationen først med genvejen Stop laserstation på den bruger, der startede den. På en ældre udgave uden stopgenvej: log stationsbrugeren helt af, og kør den første opdatering fra en separat administratorsession. Serveren og køerne er ikke ændret.'
  }
  throw "Et program fra serverens runtime kører uden for de styrede serveropgaver (proces $($process.ProcessId)). Luk programmet, og prøv opdateringen igen. Serveren og køerne er ikke ændret."
 }
 Write-Output 'complete-school-setup-and-controlled-runtime'
 exit 0
}
if($Action -eq 'Hold'){foreach($item in $owned){Disable-ScheduledTask -TaskName $item.TaskName -TaskPath '\'|Out-Null;Stop-ScheduledTask -TaskName $item.TaskName -TaskPath '\'};exit 0}
$rows=@(foreach($item in $owned){
 $xml=Export-ScheduledTask -TaskName $item.TaskName -TaskPath '\'
 @{name=$item.TaskName;xml=$xml;configuration=(Get-TaskConfiguration $xml);enabled=[bool]$item.Settings.Enabled;running=($item.State -eq 'Running')}
})
if($Action -eq 'Inspect'){Write-Output 'owned-flat-server-and-enrollment-tasks';exit 0}
$record=Join-Path $Journal 'task-state.json'
if($Action -eq 'Stop'){
 if(-not(Test-Path -LiteralPath $record)){
  @{schema=2;tasks=$rows}|ConvertTo-Json -Depth 8|Set-Content -LiteralPath $record -Encoding UTF8
 }else{
  $before=Get-Content -LiteralPath $record -Raw|ConvertFrom-Json
  if($before.schema -ne 2 -or @($before.tasks).Count -ne $rows.Count){throw 'Task set changed since snapshot'}
  foreach($row in $rows){$old=@($before.tasks|Where-Object {$_.name -ceq $row.name});if($old.Count -ne 1 -or $old[0].configuration -cne $row.configuration){throw 'Task changed since snapshot'}}
 }
 foreach($row in $rows){Disable-ScheduledTask -TaskName $row.name -TaskPath '\'|Out-Null;Stop-ScheduledTask -TaskName $row.name -TaskPath '\'}
 $deadline=[DateTime]::UtcNow.AddSeconds(25)
 do{
  $remaining=@(Get-CimInstance Win32_Process|Where-Object{$exe=[string]$_.ExecutablePath;$exe.StartsWith((Join-Path $expected 'runtime\'),[StringComparison]::OrdinalIgnoreCase)})
  if($remaining.Count -eq 0){exit 0}
  Start-Sleep -Milliseconds 250
 }while([DateTime]::UtcNow -lt $deadline)
 throw 'Owned runtime processes remain; no process is killed by name'
}
$before=Get-Content -LiteralPath $record -Raw|ConvertFrom-Json
if($before.schema -ne 2 -or @($before.tasks).Count -ne $rows.Count){throw 'Task set changed; restoration refused'}
foreach($row in $rows){
 $old=@($before.tasks|Where-Object {$_.name -ceq $row.name})
 if($old.Count -ne 1 -or $old[0].configuration -cne $row.configuration){throw 'Task changed; restoration refused'}
}
foreach($row in $before.tasks){
 if($row.enabled){Enable-ScheduledTask -TaskName $row.name -TaskPath '\'|Out-Null}
 if($row.running){Start-ScheduledTask -TaskName $row.name -TaskPath '\'}
}

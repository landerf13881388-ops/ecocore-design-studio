#Requires -Version 5.1
<#
.SYNOPSIS
    Prepares and validates the Studio Tauri shell on Windows.

.DESCRIPTION
    Installs missing prerequisites through winget, installs the locked npm
    dependencies, runs the JS/Rust checks, opens the Tauri dev shell for a
    manual canvas/import/file-lifecycle smoke test, builds the production
    binary, and opens that binary with the dev server stopped for a second
    manual check.

    This script never handles credentials, Drive access, remote control, or
    native file I/O. It only prepares and tests the local project directory.

.PARAMETER NoInstall
    Do not install missing prerequisites. Fail with an actionable message.

.PARAMETER SkipTests
    Skip npm test. Typecheck and build still run.

.PARAMETER SkipDevSmoke
    Do not start the Tauri dev shell.

.PARAMETER SkipReleaseSmoke
    Do not build or launch the production binary.

.PARAMETER CleanupAfter
    Remove node_modules, dist, and src-tauri\target after all checks finish.
    This is useful before creating a workspace snapshot, but it makes the next
    local run require npm ci and a Rust rebuild.
#>
[CmdletBinding()]
param(
    [switch]$NoInstall,
    [switch]$SkipTests,
    [switch]$SkipDevSmoke,
    [switch]$SkipReleaseSmoke,
    [switch]$CleanupAfter
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $RepoRoot

function Write-Step {
    param([Parameter(Mandatory = $true)][string]$Message)
    Write-Host "`n==> $Message" -ForegroundColor Cyan
}

function Refresh-ProcessPath {
    $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $extraPaths = @(
        (Join-Path $env:USERPROFILE '.cargo\bin'),
        (Join-Path $env:ProgramFiles 'nodejs'),
        (Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer')
    )
    $parts = @($machinePath -split ';') + @($userPath -split ';') + $extraPaths
    $env:Path = ($parts | Where-Object {
        -not [string]::IsNullOrWhiteSpace($_)
    } | Select-Object -Unique) -join ';'
}

function Get-ToolPath {
    param([Parameter(Mandatory = $true)][string]$Name)
    $command = Get-Command $Name -ErrorAction SilentlyContinue
    if ($null -eq $command) {
        return $null
    }
    return $command.Source
}

function Invoke-External {
    param(
        [Parameter(Mandatory = $true)][string]$Label,
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $false)][string[]]$Arguments = @()
    )

    Write-Host "  $FilePath $($Arguments -join ' ')" -ForegroundColor DarkGray
    # PowerShell 5.1 promotes native stderr to the Error stream. Rustup and
    # Cargo write informational messages there even when they succeed; allow
    # that stream while the process runs and inspect the native exit code
    # explicitly instead of letting $ErrorActionPreference = 'Stop' abort the
    # script on an informational stderr line.
    $previousErrorActionPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $FilePath @Arguments 2>&1
        $exitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousErrorActionPreference
    }
    if ($null -ne $output) {
        $output | ForEach-Object { Write-Host $_ }
    }
    if ($exitCode -ne 0) {
        throw "$Label failed with exit code $exitCode."
    }
}

function Get-WingetPath {
    $path = Get-ToolPath 'winget.exe'
    if ($null -eq $path) {
        throw 'winget.exe is required to install prerequisites. Install App Installer from the Microsoft Store, then run this script again.'
    }
    return $path
}

function Install-WingetPackage {
    param(
        [Parameter(Mandatory = $true)][string]$Id,
        [Parameter(Mandatory = $true)][string]$Label,
        [Parameter(Mandatory = $false)][string]$Override = ''
    )

    if ($NoInstall) {
        throw "$Label is missing and -NoInstall was supplied. Install it, then run this script again."
    }

    $winget = Get-WingetPath
    Write-Step "Installing $Label with winget"
    $arguments = @(
        'install',
        '--id', $Id,
        '--exact',
        '--source', 'winget',
        '--accept-source-agreements',
        '--accept-package-agreements',
        '--silent'
    )
    if (-not [string]::IsNullOrWhiteSpace($Override)) {
        $arguments += @('--override', $Override)
    }
    Invoke-External -Label "Install $Label" -FilePath $winget -Arguments $arguments
    Refresh-ProcessPath
}

function Ensure-Node {
    $node = Get-ToolPath 'node.exe'
    if ($null -eq $node) {
        Install-WingetPackage -Id 'OpenJS.NodeJS.LTS' -Label 'Node.js LTS'
        $node = Get-ToolPath 'node.exe'
    }
    if ($null -eq $node) {
        throw 'Node.js is still unavailable after installation. Restart PowerShell and run this script again.'
    }

    $version = (& $node --version).Trim()
    Write-Host "  Node.js $version"
    if ($version -match '^v(\d+)\.(\d+)') {
        $major = [int]$Matches[1]
        $minor = [int]$Matches[2]
        $supported = ($major -eq 22 -and $minor -ge 12) -or $major -eq 24 -or $major -ge 26
        if (-not $supported) {
            Write-Warning 'Vitest 5 supports Node.js 22.12+, 24.x, or 26+; install a supported version before treating the JavaScript validation as release evidence.'
        }
    }
}

function Ensure-Rust {
    $cargo = Get-ToolPath 'cargo.exe'
    if ($null -eq $cargo) {
        Install-WingetPackage -Id 'Rustlang.Rustup' -Label 'Rustup and the stable Rust toolchain'
        $cargo = Get-ToolPath 'cargo.exe'
    }
    if ($null -eq $cargo) {
        throw 'Cargo is still unavailable after installation. Restart PowerShell and run this script again.'
    }

    $rustup = Get-ToolPath 'rustup.exe'
    if ($null -ne $rustup) {
        Invoke-External -Label 'Select the stable Rust toolchain' -FilePath $rustup -Arguments @('default', 'stable')
    }
    $version = (& $cargo --version).Trim()
    Write-Host "  $version"
}

function Test-WebView2Runtime {
    $roots = @(
        (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\EdgeWebView\Application'),
        (Join-Path $env:ProgramFiles 'Microsoft\EdgeWebView\Application')
    )
    foreach ($root in $roots) {
        if (Test-Path -LiteralPath $root) {
            $runtime = Get-ChildItem -LiteralPath $root -Filter 'msedgewebview2.exe' -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($null -ne $runtime) {
                return $true
            }
        }
    }
    return $false
}

function Test-MsvcToolchain {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path -LiteralPath $vswhere) {
        $installation = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null | Select-Object -First 1
        if (-not [string]::IsNullOrWhiteSpace($installation)) {
            return $true
        }
    }
    return $null -ne (Get-ToolPath 'cl.exe')
}

function Ensure-WindowsBuildPrerequisites {
    if (-not (Test-WebView2Runtime)) {
        Install-WingetPackage -Id 'Microsoft.EdgeWebView2Runtime' -Label 'Microsoft Edge WebView2 Runtime'
    } else {
        Write-Host '  WebView2 Runtime detected.'
    }

    if (-not (Test-MsvcToolchain)) {
        $override = '--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended'
        Install-WingetPackage -Id 'Microsoft.VisualStudio.2022.BuildTools' -Label 'Visual Studio C++ Build Tools and Windows SDK' -Override $override
    } else {
        Write-Host '  MSVC C++ build tools detected.'
    }
}

function Stop-ProcessTree {
    param([Parameter(Mandatory = $true)][int]$ProcessId)
    $taskkill = Get-ToolPath 'taskkill.exe'
    if ($null -ne $taskkill) {
        & $taskkill /PID $ProcessId /T /F *> $null
    }
}

function Show-LogTail {
    param([Parameter(Mandatory = $true)][string]$Path)
    if (Test-Path -LiteralPath $Path) {
        Write-Host "`n--- $Path (tail) ---" -ForegroundColor DarkGray
        Get-Content -LiteralPath $Path -Tail 40
    }
}

function Read-ManualStatus {
    param([Parameter(Mandatory = $true)][string]$Label)

    do {
        $status = (Read-Host "  Enter PASS or FAIL for: $Label").Trim().ToUpperInvariant()
    } while ($status -ne 'PASS' -and $status -ne 'FAIL')

    if ($status -eq 'PASS') {
        Write-Host "  [PASS] $Label" -ForegroundColor Green
    } else {
        Write-Host "  [FAIL] $Label" -ForegroundColor Red
    }
    return $status
}

function Read-UserPath {
    param([Parameter(Mandatory = $true)][string]$Prompt)

    $value = (Read-Host $Prompt).Trim()
    if ($value.Length -ge 2 -and $value.StartsWith('"') -and $value.EndsWith('"')) {
        return $value.Substring(1, $value.Length - 2)
    }
    return $value
}

function Start-DevSmoke {
    if ($SkipDevSmoke) {
        Write-Host '  Dev smoke test skipped.' -ForegroundColor Yellow
        return
    }

    Write-Step 'Starting Tauri dev shell for manual Windows smoke test'
    $npm = Get-ToolPath 'npm.cmd'
    if ($null -eq $npm) {
        throw 'npm.cmd is unavailable.'
    }

    $logPath = Join-Path $env:TEMP ("studio-tauri-dev-{0}.log" -f $PID)
    $errorLogPath = "$logPath.err"
    Remove-Item -LiteralPath $logPath, $errorLogPath -Force -ErrorAction SilentlyContinue
    $process = Start-Process -FilePath $npm -ArgumentList @('run', 'tauri', 'dev') -WorkingDirectory $RepoRoot -RedirectStandardOutput $logPath -RedirectStandardError $errorLogPath -PassThru

    try {
        Write-Host "  Tauri dev process started (PID $($process.Id))."
        Write-Host '  Complete the following real Windows actions in the Studio window:'
        Write-Host '    1. Confirm the initial window opens to Start Center, not a blank Editor or demo document.'
        Write-Host '    2. Choose New, submit a valid preset, and verify the Editor is created only after submission.'
        Write-Host '    3. Confirm the canvas and initial scene are visible; create and drag a Rect.'
        Write-Host '    4. File -> Import opens the native image picker and displays an image on canvas.'
        Write-Host '    5. File -> Close project on the clean Editor returns directly to Start Center.'
        Write-Host '    6. Choose Open, load a real .studio file, and verify the existing Open flow enters the Editor.'
        Write-Host '    7. File -> Save As opens the native picker; save a .studio file.'
        Write-Host '    8. Start Center lists the saved file as an available Recent project.'
        Write-Host '    9. Change the document, use File -> Save, and verify the bottom-left Saved notice.'
        Write-Host '   10. Return to Start Center, open the Recent entry, and verify the changed content returns.'
        Write-Host '   11. Make the project dirty, use File -> Close project, Cancel, and verify the same Editor content remains.'
        Write-Host '   12. Invoke Close project again, choose Discard, and verify Start Center returns without a replacement document.'
        Write-Host '   13. Delete a test .studio file outside Studio; Start Center must show its Recent row as missing.'
        Write-Host '   14. Forget an available Recent entry; its file must remain on disk and its row must disappear.'
        Write-Host '   15. Test a locked destination and a deleted target; Save must fail without creating a new file.'
        Write-Host '   16. DevTools shows [Studio] project file adapter: tauri-native.'

        $manualResults = [ordered]@{}
        $manualResults['Initial Start Center without Editor'] = Read-ManualStatus 'Initial Start Center without Editor'
        $manualResults['Launcher New creates only after submit'] = Read-ManualStatus 'Launcher New creates only after submit'
        $manualResults['Canvas and Rect interaction'] = Read-ManualStatus 'Canvas and Rect interaction'
        $manualResults['Native image import'] = Read-ManualStatus 'Native image import'
        $manualResults['Clean Close project returns to Start Center'] = Read-ManualStatus 'Clean Close project returns to Start Center'
        $manualResults['Native Open flow'] = Read-ManualStatus 'Native Open flow'
        $manualResults['Native Save As picker'] = Read-ManualStatus 'Native Save As picker'
        $manualResults['Saved file appears in Recent'] = Read-ManualStatus 'Saved file appears in Recent'
        $manualResults['Native Save and bottom-left Saved notice'] = Read-ManualStatus 'Native Save and bottom-left Saved notice'
        $manualResults['Recent Open restores changed content'] = Read-ManualStatus 'Recent Open restores changed content'
        $manualResults['Dirty Close Cancel preserves the Editor'] = Read-ManualStatus 'Dirty Close Cancel preserves the Editor'
        $manualResults['Dirty Close Discard returns to Start Center'] = Read-ManualStatus 'Dirty Close Discard returns to Start Center'

        $missingPath = Read-UserPath '  Enter the full path of the .studio file deleted outside Studio'
        if (-not [string]::IsNullOrWhiteSpace($missingPath) -and -not (Test-Path -LiteralPath $missingPath -PathType Leaf)) {
            Write-Host "  [PASS] Deleted test project is absent on disk: $missingPath" -ForegroundColor Green
            $manualResults['Deleted test project is absent on disk'] = 'PASS'
        } else {
            Write-Host "  [FAIL] Deleted test project is still present or no path was supplied: $missingPath" -ForegroundColor Red
            $manualResults['Deleted test project is absent on disk'] = 'FAIL'
        }
        $manualResults['Recent displays deleted project as missing'] = Read-ManualStatus 'Recent displays deleted project as missing'

        $preservedPath = Read-UserPath '  Enter the full path of an available .studio file after Forget'
        if (-not [string]::IsNullOrWhiteSpace($preservedPath) -and (Test-Path -LiteralPath $preservedPath -PathType Leaf)) {
            Write-Host "  [PASS] Forget preserved the project file on disk: $preservedPath" -ForegroundColor Green
            $manualResults['Forget preserves the project file on disk'] = 'PASS'
        } else {
            Write-Host "  [FAIL] Forget did not leave an available project file at the supplied path: $preservedPath" -ForegroundColor Red
            $manualResults['Forget preserves the project file on disk'] = 'FAIL'
        }
        $manualResults['Forget removes the Recent record'] = Read-ManualStatus 'Forget removes the Recent record'
        $manualResults['Native Save failure and stale-target behavior'] = Read-ManualStatus 'Native Save failure and stale-target behavior'
        $manualResults['Tauri native adapter is reported'] = Read-ManualStatus 'Tauri native adapter is reported'

        Write-Host '  Manual dev/native smoke summary:'
        foreach ($result in $manualResults.GetEnumerator()) {
            $color = if ($result.Value -eq 'PASS') { 'Green' } else { 'Red' }
            Write-Host "    [$($result.Value)] $($result.Key)" -ForegroundColor $color
        }
        $failures = @($manualResults.GetEnumerator() | Where-Object { $_.Value -eq 'FAIL' })
        if ($failures.Count -gt 0) {
            throw ('Manual dev/native smoke test reported FAIL: ' + (($failures | ForEach-Object { $_.Key }) -join '; '))
        }
        Show-LogTail -Path $logPath
        Show-LogTail -Path $errorLogPath
    } finally {
        if (-not $process.HasExited) {
            Write-Host '  Stopping the Tauri dev process tree.'
            Stop-ProcessTree -ProcessId $process.Id
        }
    }
}

function Assert-DevPortStopped {
    $getNetTcpConnection = Get-ToolPath 'Get-NetTCPConnection'
    if ($null -eq $getNetTcpConnection) {
        return
    }
    $listeners = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
    if ($null -ne $listeners) {
        Write-Warning 'Port 3000 is still listening. Stop the process before validating the production binary.'
    } else {
        Write-Host '  Port 3000 is not listening; production validation is using dist/.'
    }
}

function Start-ReleaseSmoke {
    if ($SkipReleaseSmoke) {
        Write-Host '  Release smoke test skipped.' -ForegroundColor Yellow
        return
    }

    Write-Step 'Building the production Tauri binary without bundling'
    $npm = Get-ToolPath 'npm.cmd'
    Invoke-External -Label 'tauri build' -FilePath $npm -Arguments @('run', 'tauri', 'build')
    Assert-DevPortStopped

    $releaseDir = Join-Path $RepoRoot 'src-tauri\target\release'
    $releaseExe = Join-Path $releaseDir 'app.exe'
    if (-not (Test-Path -LiteralPath $releaseExe)) {
        $releaseExeItem = Get-ChildItem -LiteralPath $releaseDir -Filter '*.exe' -File -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -eq $releaseExeItem) {
            throw "No release executable was found in $releaseDir."
        }
        $releaseExe = $releaseExeItem.FullName
    }

    Write-Step "Starting production binary: $releaseExe"
    $process = Start-Process -FilePath $releaseExe -WorkingDirectory $releaseDir -PassThru
    try {
        Start-Sleep -Seconds 5
        if ($process.HasExited) {
            throw "Production binary exited immediately with code $($process.ExitCode)."
        }
        Write-Host '  Verify that the production window opens to Start Center with the dev server stopped.'
        Write-Host '  Repeat New, Open, Save As, Save, Recent Open, and Forget with a real .studio file.'
        Write-Host '  Repeat dirty File -> Close project and verify Save/Discard/Cancel behavior.'
        Write-Host '  Verify a deleted Recent target is shown as missing and can be forgotten without deleting any replacement file.'
        Write-Host '  Do not report the earlier browser-like WebView2 flow as native atomic I/O.'
        $releaseResults = [ordered]@{}
        $releaseResults['Production Start Center loads without the dev server'] = Read-ManualStatus 'Production Start Center loads without the dev server'
        $releaseResults['Production New/Open/Save/Recent/Forget flow'] = Read-ManualStatus 'Production New/Open/Save/Recent/Forget flow'
        $releaseResults['Production dirty Close project guard'] = Read-ManualStatus 'Production dirty Close project guard'
        $releaseResults['Production missing Recent behavior'] = Read-ManualStatus 'Production missing Recent behavior'
        Write-Host '  Manual production/native smoke summary:'
        foreach ($result in $releaseResults.GetEnumerator()) {
            $color = if ($result.Value -eq 'PASS') { 'Green' } else { 'Red' }
            Write-Host "    [$($result.Value)] $($result.Key)" -ForegroundColor $color
        }
        $failures = @($releaseResults.GetEnumerator() | Where-Object { $_.Value -eq 'FAIL' })
        if ($failures.Count -gt 0) {
            throw ('Manual production/native smoke test reported FAIL: ' + (($failures | ForEach-Object { $_.Key }) -join '; '))
        }
    } finally {
        if (-not $process.HasExited) {
            Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
        }
    }
}

function Assert-LauncherCheckout {
    $startCenterPath = Join-Path $RepoRoot 'src\ui\StartCenter.tsx'
    if (-not (Test-Path -LiteralPath $startCenterPath -PathType Leaf)) {
        throw 'StartCenter.tsx is missing. Use the M10.2a candidate checkout.'
    }

    foreach ($obsoletePath in @(
        (Join-Path $RepoRoot 'src\ui\ProjectLauncher.tsx'),
        (Join-Path $RepoRoot 'src\ui\ProjectLauncher.test.tsx')
    )) {
        if (Test-Path -LiteralPath $obsoletePath -PathType Leaf) {
            throw "Obsolete ProjectLauncher file detected at $obsoletePath. Extract the candidate into a clean directory instead of overlaying an older checkout."
        }
    }
}

function Remove-GeneratedOutputs {
    if (-not $CleanupAfter) {
        return
    }
    Write-Step 'Removing generated outputs after validation'
    foreach ($path in @(
        (Join-Path $RepoRoot 'node_modules'),
        (Join-Path $RepoRoot 'dist'),
        (Join-Path $RepoRoot 'src-tauri\target')
    )) {
        if (Test-Path -LiteralPath $path) {
            Remove-Item -LiteralPath $path -Recurse -Force
            Write-Host "  Removed $path"
        }
    }
}

try {
    if ($env:OS -ne 'Windows_NT') {
        throw 'This script must be run on Windows.'
    }
    if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot 'package.json'))) {
        throw "package.json was not found. Run this script from the Studio project checkout."
    }
    Assert-LauncherCheckout

    Write-Step 'Preparing Studio Tauri shell'
    Refresh-ProcessPath
    Ensure-Node
    Ensure-Rust
    Ensure-WindowsBuildPrerequisites
    Refresh-ProcessPath

    $npm = Get-ToolPath 'npm.cmd'
    $cargo = Get-ToolPath 'cargo.exe'
    if ($null -eq $npm -or $null -eq $cargo) {
        throw 'Node/npm or Rust/Cargo is unavailable after prerequisite setup. Restart PowerShell and retry.'
    }

    Write-Step 'Installing locked JavaScript dependencies'
    Invoke-External -Label 'npm ci' -FilePath $npm -Arguments @('ci')

    Write-Step 'Running typecheck'
    Invoke-External -Label 'npm run typecheck' -FilePath $npm -Arguments @('run', 'typecheck')

    if (-not $SkipTests) {
        Write-Step 'Running test suite'
        # The deterministic store torture test can exceed Vitest's default
        # 5-second per-test timeout on a Windows workstation while remaining
        # healthy; keep the Windows smoke gate from reporting a false timeout.
        Invoke-External -Label 'npm test' -FilePath $npm -Arguments @('run', 'test', '--', '--testTimeout=15000')
    } else {
        Write-Host '  Test suite skipped.' -ForegroundColor Yellow
    }

    Write-Step 'Building the Vite production assets'
    Invoke-External -Label 'npm run build' -FilePath $npm -Arguments @('run', 'build')

    Write-Step 'Checking the Tauri Rust shell'
    $manifestPath = Join-Path $RepoRoot 'src-tauri\Cargo.toml'
    Invoke-External -Label 'cargo check' -FilePath $cargo -Arguments @('check', '--manifest-path', $manifestPath)

    Write-Step 'Running native Windows file-boundary tests'
    Invoke-External -Label 'cargo test (native file boundary)' -FilePath $cargo -Arguments @('test', '--manifest-path', $manifestPath, 'native_file', '--', '--nocapture')

    Start-DevSmoke
    Start-ReleaseSmoke
    Remove-GeneratedOutputs

    Write-Host "`nAll automated steps completed. Native picker/file-lifecycle and failure results remain the operator's Windows smoke-test evidence." -ForegroundColor Green
} catch {
    Write-Error $_
    exit 1
}

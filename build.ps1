# WebBuddy build wrapper for Windows.
#   .\build.ps1              full pipeline
#   .\build.ps1 --skip-tests package only
$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

$python = $null
foreach ($candidate in @("python", "python3", "py")) {
    $command = Get-Command $candidate -ErrorAction SilentlyContinue
    if ($command) { $python = $command.Source; break }
}

if (-not $python) {
    Write-Error "Python 3 is required to build WebBuddy (tried python, python3, py)."
    exit 1
}

& $python build.py @args
exit $LASTEXITCODE

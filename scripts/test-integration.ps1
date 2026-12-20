# TL-F19 through TL-F24 and TL-F26. Run only the restaurant app's disposable database suites.
$ErrorActionPreference = 'Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    foreach ($suite in 'test-fulfillment.ps1', 'test-vercel.ps1') {
        pwsh -NoProfile -File (Join-Path $PSScriptRoot $suite)
        if ($LASTEXITCODE -ne 0) { throw "$suite failed" }
    }
} finally {
    Pop-Location
}

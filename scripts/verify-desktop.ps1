param(
    [string]$ImagePath = '',
    [string]$ResultName = 'desktop-verification',
    [double]$SkyFraction = 1.0,
    [switch]$VerifyExport
)
$ErrorActionPreference = 'Stop'
$workspace = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$output = Join-Path $workspace ".tools\$ResultName.json"
$env:ASTROLABE_SELF_TEST_OUTPUT = $output
$env:ASTROLABE_SELF_TEST_SKY = $SkyFraction.ToString([System.Globalization.CultureInfo]::InvariantCulture)
if ($ImagePath) { $env:ASTROLABE_SELF_TEST_IMAGE = (Resolve-Path -LiteralPath $ImagePath).Path }
if ($VerifyExport) { $env:ASTROLABE_SELF_TEST_EXPORT = '1' }
try {
    if (Test-Path -LiteralPath $output) { Remove-Item -LiteralPath $output }
    $process = Start-Process -FilePath (Join-Path $workspace 'src-tauri\target\debug\astrolabe.exe') -WorkingDirectory $workspace -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $output)) {
        throw "Desktop verification failed with exit code $($process.ExitCode)."
    }
    $result = Get-Content -LiteralPath $output -Raw | ConvertFrom-Json
    if (-not $result.Ok) { throw ($result.Err | Out-String) }
    $quality = $result.Ok.quality
    Write-Output "Desktop verification passed: $($quality.status), $($quality.matchedStars) anchors, $($quality.residualBeforePx) -> $($quality.residualAfterPx) px."
    Write-Output "Result: $output"
} finally {
    Remove-Item Env:\ASTROLABE_SELF_TEST_OUTPUT -ErrorAction SilentlyContinue
    Remove-Item Env:\ASTROLABE_SELF_TEST_IMAGE -ErrorAction SilentlyContinue
    Remove-Item Env:\ASTROLABE_SELF_TEST_SKY -ErrorAction SilentlyContinue
    Remove-Item Env:\ASTROLABE_SELF_TEST_EXPORT -ErrorAction SilentlyContinue
}

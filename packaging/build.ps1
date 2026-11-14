#Requires -Version 7.0
<#
.SYNOPSIS
    Build the distributable artifacts for @local/dsh-ui-port-mirror.

.DESCRIPTION
    Produces two files in <plugin>/dist (git-ignored):

      dsh-ui-port-mirror-<version>.tgz        installable package (pnpm/npm pack)
      dsh-ui-port-mirror-skill-<version>.zip  agent-facing skill bundle: SKILL.md,
                                              references/, and the tarball under plugin/

    The zip extracts into a skill root (for example ~/.dsh/skills) as
    dsh-ui-port-mirror/SKILL.md, which is what an Agent needs to install the plugin.

.PARAMETER KeepStage
    Keep the staged skill directory (dist/stage) for inspection.

.EXAMPLE
    pwsh -File packaging/build.ps1
#>
[CmdletBinding()]
param(
    [switch]$KeepStage
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$name = 'dsh-ui-port-mirror'
$skillSource = Join-Path $PSScriptRoot 'skill'
$dist = Join-Path $root 'dist'

$manifest = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$version = $manifest.version
if ([string]::IsNullOrWhiteSpace($version)) { throw 'package.json has no version' }

New-Item -ItemType Directory -Force -Path $dist | Out-Null
Get-ChildItem -LiteralPath $dist -File | Where-Object { $_.Name -like "$name-*" } | Remove-Item -Force
Remove-Item -LiteralPath (Join-Path $dist 'stage') -Recurse -Force -ErrorAction SilentlyContinue

# 1. Pack the package itself. Run inside the package root so the packer's own
#    `files` filtering decides what ships; the tarball is moved into dist afterwards.
Push-Location $root
try {
    $hasPnpm = $null -ne (Get-Command pnpm -ErrorAction SilentlyContinue)
    if ($hasPnpm) {
        Write-Host "packing with pnpm ..." -ForegroundColor Cyan
        & pnpm pack
    }
    else {
        Write-Host "packing with npm ..." -ForegroundColor Cyan
        & npm pack
    }
    if ($LASTEXITCODE -ne 0) { throw "packer exited with $LASTEXITCODE" }
}
finally {
    Pop-Location
}

$produced = Get-ChildItem -LiteralPath $root -File -Filter '*.tgz' |
    Where-Object { $_.Name -like "*$name*" } |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
if ($null -eq $produced) { throw 'the packer produced no tarball' }

$tarball = Join-Path $dist "$name-$version.tgz"
Move-Item -LiteralPath $produced.FullName -Destination $tarball -Force

# 2. Stage the skill bundle: SKILL.md + references/ + the tarball under plugin/.
$bundle = Join-Path $dist "stage\$name"
New-Item -ItemType Directory -Force -Path (Join-Path $bundle 'plugin') | Out-Null
Copy-Item -LiteralPath (Join-Path $skillSource 'SKILL.md') -Destination $bundle -Force
Copy-Item -LiteralPath (Join-Path $skillSource 'references') -Destination $bundle -Recurse -Force
Copy-Item -LiteralPath $tarball -Destination (Join-Path $bundle 'plugin') -Force

foreach ($required in @('SKILL.md', 'references\lan-access.md', 'references\verification.md', "plugin\$name-$version.tgz")) {
    if (-not (Test-Path -LiteralPath (Join-Path $bundle $required))) { throw "staged bundle is missing $required" }
}

# 3. Zip it. Compress-Archive keeps the bundle directory as the archive root, so
#    extracting into a skill root yields <skillRoot>/<name>/SKILL.md.
$zip = Join-Path $dist "$name-skill-$version.zip"
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
Compress-Archive -Path $bundle -DestinationPath $zip -CompressionLevel Optimal

if (-not $KeepStage) { Remove-Item -LiteralPath (Join-Path $dist 'stage') -Recurse -Force }

# 4. Report exactly what was built.
Write-Host ''
Get-ChildItem -LiteralPath $dist -File | Sort-Object Name | ForEach-Object {
    $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    '{0,-44} {1,10:N0} B  sha256 {2}' -f $_.Name, $_.Length, $hash
}
Write-Host ''
Write-Host "version $version  |  commit the packaging sources, not dist/ (git-ignored)" -ForegroundColor DarkGray

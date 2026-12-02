param(
  [switch]$Build
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
if ($Build) {
  npm run build
  if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
  npx electron-builder --win --publish never
  if ($LASTEXITCODE -ne 0) { throw 'Installer build failed.' }
}

$stamp = Get-Date -Format 'yyyy-MM-dd_HH-mm'
$destination = Join-Path $root "Бэкапы\3dprintAI-$version-$stamp"
if (Test-Path $destination) { throw "Backup path already exists: $destination" }

$source = Join-Path $destination 'source'
$artifacts = Join-Path $destination 'artifacts'
New-Item -ItemType Directory -Force -Path $source, $artifacts | Out-Null

$excludeDirs = @(
  (Join-Path $root 'node_modules'),
  (Join-Path $root 'out'),
  (Join-Path $root 'dist'),
  (Join-Path $root 'release'),
  (Join-Path $root '.git'),
  (Join-Path $root 'screenshots'),
  (Join-Path $root 'Бэкапы'),
  (Join-Path $root '.tmp-orca-src'),
  (Join-Path $root '.tmp-anycubic-cli'),
  (Join-Path $root '.tmp-qidi-extract'),
  (Join-Path $root '.tmp-app-172'),
  (Join-Path $root '.tmp-app-173'),
  (Join-Path $root '.tmp-cut-handoff'),
  (Join-Path $root '.tmp-cut-handoff2')
)
robocopy $root $source /E /XD $excludeDirs /XF *.log | Out-Null
if ($LASTEXITCODE -gt 7) { throw "robocopy failed with exit code $LASTEXITCODE" }

$setup = Join-Path $root "release\3dprintAI-$version-setup.exe"
$blockmap = "$setup.blockmap"
$portable = Join-Path $root "release\3dprintAI-$version-portable.exe"
$latest = Join-Path $root 'release\latest.yml'
foreach ($file in @($setup, $blockmap, $portable, $latest)) {
  if (Test-Path $file) { Copy-Item $file $artifacts -Force }
  else { Write-Warning "Release asset not found: $file" }
}

$setupHash = if (Test-Path $setup) { (Get-FileHash $setup -Algorithm SHA256).Hash } else { 'not built' }
$portableHash = if (Test-Path $portable) { (Get-FileHash $portable -Algorithm SHA256).Hash } else { 'not built' }
$commit = git rev-parse --short HEAD
$tag = (git tag --points-at HEAD | Select-Object -First 1)

$versionText = @(
  "3dprintAI $version",
  "Backup date: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')",
  "Git commit: $commit",
  "Git tag: $tag",
  "",
  "Installer: 3dprintAI-$version-setup.exe",
  "SHA-256: $setupHash",
  "Portable: 3dprintAI-$version-portable.exe",
  "SHA-256: $portableHash"
)
$versionText | Set-Content (Join-Path $destination 'VERSION.txt') -Encoding utf8

Write-Host "Backup created: $destination"
Get-ChildItem $artifacts | Select-Object Name, Length | Format-Table -AutoSize
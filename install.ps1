param(
  [switch]$Link,
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
$RepoDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PluginName = "duo"
$PluginsDir = Join-Path $HOME ".gemini\config\plugins"
$TargetDir = Join-Path $PluginsDir $PluginName

if ($Uninstall) {
  if (Test-Path $TargetDir) {
    Remove-Item -Recurse -Force $TargetDir
    Write-Host "Removed $TargetDir"
  } else {
    Write-Host "Nothing to remove at $TargetDir"
  }
  exit 0
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Error "Node.js (>= 20) is required but was not found on PATH."
}
$nodeMajor = [int]((node -p "process.versions.node.split('.')[0]").Trim())
if ($nodeMajor -lt 20) {
  Write-Error "Node.js >= 20 is required."
}

New-Item -ItemType Directory -Force -Path $PluginsDir | Out-Null
if (Test-Path $TargetDir) {
  Remove-Item -Recurse -Force $TargetDir
}

if ($Link) {
  New-Item -ItemType SymbolicLink -Path $TargetDir -Target $RepoDir | Out-Null
  Write-Host "Linked $RepoDir -> $TargetDir"
} else {
  New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
  foreach ($item in @("plugin.json", "mcp_config.json", "LICENSE", "README.md", "assets", "rules", "skills", "src")) {
    Copy-Item -Recurse -Force (Join-Path $RepoDir $item) $TargetDir
  }
  $localRule = Join-Path $TargetDir "rules\AGENTS.local.md"
  if (Test-Path $localRule) { Remove-Item -Force $localRule }
  Write-Host "Installed $PluginName into $TargetDir"
}

Write-Host "Done! Antigravity will load '$PluginName' automatically on the next turn."

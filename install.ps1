param(
  [switch]$Copy,
  [string]$TargetRoot = (Join-Path $env:USERPROFILE ".copilot")
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$SkillsTarget = Join-Path $TargetRoot "skills"
$InstructionsTarget = Join-Path $TargetRoot "instructions"
$EvalsTarget = Join-Path $TargetRoot "evals"
$ScriptsTarget = Join-Path $TargetRoot "scripts"

New-Item -ItemType Directory -Path $SkillsTarget -Force | Out-Null
New-Item -ItemType Directory -Path $InstructionsTarget -Force | Out-Null

function Remove-ExistingPath {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $item = Get-Item -LiteralPath $Path -Force
  if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
    if ($item.PSIsContainer) {
      [System.IO.Directory]::Delete($Path)
    } else {
      Remove-Item -LiteralPath $Path -Force
    }
  } else {
    Remove-Item -LiteralPath $Path -Recurse -Force
  }
}

Get-ChildItem -Path (Join-Path $RepoRoot "skills") -Directory | ForEach-Object {
  $dest = Join-Path $SkillsTarget $_.Name
  Remove-ExistingPath $dest
  if ($Copy) {
    Copy-Item -LiteralPath $_.FullName -Destination $dest -Recurse -Force
    Write-Output "Copied skill: $($_.Name)"
  } else {
    New-Item -ItemType Junction -Path $dest -Target $_.FullName | Out-Null
    Write-Output "Linked skill: $($_.Name) -> $($_.FullName)"
  }
}

$defaultsSrc = Join-Path $RepoRoot "instructions\personal-defaults.instructions.md"
$defaultsDest = Join-Path $InstructionsTarget "personal-defaults.instructions.md"
Remove-ExistingPath $defaultsDest
if ($Copy) {
  Copy-Item -LiteralPath $defaultsSrc -Destination $defaultsDest -Force
  Write-Output "Copied instruction: personal-defaults.instructions.md"
} else {
  try {
    New-Item -ItemType HardLink -Path $defaultsDest -Target $defaultsSrc | Out-Null
    Write-Output "Hard-linked instruction: personal-defaults.instructions.md"
  } catch {
    Copy-Item -LiteralPath $defaultsSrc -Destination $defaultsDest -Force
    Write-Output "Copied instruction (cross-volume fallback): personal-defaults.instructions.md"
  }
}

$evalsSrc = Join-Path $RepoRoot "evals"
Remove-ExistingPath $EvalsTarget
if ($Copy) {
  Copy-Item -LiteralPath $evalsSrc -Destination $EvalsTarget -Recurse -Force
  Write-Output "Copied evals directory"
} else {
  New-Item -ItemType Junction -Path $EvalsTarget -Target $evalsSrc | Out-Null
  Write-Output "Linked evals -> $evalsSrc"
}

$scriptsSrc = Join-Path $RepoRoot "scripts"
if (Test-Path -LiteralPath $scriptsSrc) {
  Remove-ExistingPath $ScriptsTarget
  if ($Copy) {
    Copy-Item -LiteralPath $scriptsSrc -Destination $ScriptsTarget -Recurse -Force
    Write-Output "Copied scripts directory"
  } else {
    New-Item -ItemType Junction -Path $ScriptsTarget -Target $scriptsSrc | Out-Null
    Write-Output "Linked scripts -> $scriptsSrc"
  }
}

$machineLocal = Join-Path $InstructionsTarget "machine-local.instructions.md"
if (-not (Test-Path -LiteralPath $machineLocal)) {
  Write-Output "Note: $machineLocal does not exist yet. Copy instructions/machine-local.instructions.example.md there if you need host-specific defaults."
}

$knowledgeRoots = Join-Path $TargetRoot "knowledge-roots.json"
if (-not (Test-Path -LiteralPath $knowledgeRoots)) {
  Write-Output "Note: $knowledgeRoots does not exist yet. Copy config/knowledge-roots.example.json there to configure personal or work OneDrive knowledge roots."
}

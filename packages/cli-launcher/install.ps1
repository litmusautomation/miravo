# Installs Miravo on Windows x64. Needs PowerShell 5.1 or later.
#
#   irm https://cdn.jsdelivr.net/npm/@litmusio/miravo/install.ps1 | iex
#   $env:MIRAVO_VERSION = "0.15.0"; irm https://cdn.jsdelivr.net/npm/@litmusio/miravo/install.ps1 | iex
#
# MIRAVO_INSTALL_DIR: install directory (default %LOCALAPPDATA%\Programs\miravo).
# MIRAVO_INSTALL_REGISTRY: npm registry to download from (default https://registry.npmjs.org).
# MIRAVO_INSTALL_SKILL: 1 installs the Miravo agent skill without asking, 0 skips it.
# MIRAVO_NO_MODIFY_PATH: 1 leaves the user PATH unchanged.

# Runs in a script block, so that under `irm | iex` its variables and
# preferences stay out of the user's session and a failure ends the install
# without closing the PowerShell window.
& {
  $ErrorActionPreference = "Stop"
  $ProgressPreference = "SilentlyContinue"
  $Version = $env:MIRAVO_VERSION
  $Package = "@litmusio/miravo"
  $PlatformPackage = "@litmusio/miravo-cli-windows-x64"
  $VersionsUrl = "https://www.npmjs.com/package/${Package}?activeTab=versions"
  $Registry = if ($env:MIRAVO_INSTALL_REGISTRY) { $env:MIRAVO_INSTALL_REGISTRY.TrimEnd("/") } else { "https://registry.npmjs.org" }
  $InstallDir = if ($env:MIRAVO_INSTALL_DIR) { $env:MIRAVO_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Programs\miravo" }

  $Retry = "Retry; if it persists, report it at https://github.com/litmusautomation/miravo/issues."

  function Fail([string]$Message, [string]$Fix) {
    throw "miravo install: $Message`n$Fix"
  }

  # Windows PowerShell 5.1 does not offer TLS 1.2 by default.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  # A 32-bit PowerShell on 64-bit Windows reports x86 here and the real
  # architecture in PROCESSOR_ARCHITEW6432.
  $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  if ($arch -ne "AMD64") {
    Fail "Windows $arch is not supported." "Use the Docker image ghcr.io/litmusautomation/miravo."
  }
  # Windows' own tar: a tar from Git for Windows earlier on PATH reads C: as
  # a remote host.
  $tar = Join-Path $env:SystemRoot "System32\tar.exe"
  if (-not (Test-Path $tar)) {
    Fail "needs tar.exe, which ships with Windows 10 1803 and later." "Update Windows, or install with npm (npm install -g $Package)."
  }

  if (-not $Version) {
    try {
      $Version = (Invoke-RestMethod "$Registry/-/package/$($Package.Replace('/', '%2f'))/dist-tags").latest
    } catch {
      Fail "could not get the latest version from ${Registry}: $($_.Exception.Message)" "Check your network, or pin a version with `$env:MIRAVO_VERSION (see $VersionsUrl)."
    }
  }
  $Version = $Version.TrimStart("v")

  $dest = Join-Path $InstallDir "miravo.exe"
  $installedVersion = ""
  $payload = @("miravo.exe", "console-dist\index.html", "nodesets\Opc.Ua.NodeSet2.xml", "native\miravo-s7.node", "licenses\LICENSE")
  $missing = @($payload | Where-Object { -not (Test-Path -LiteralPath (Join-Path $InstallDir $_) -PathType Leaf) })
  if ($missing.Count -eq 0) {
    $ErrorActionPreference = "Continue"
    try {
      $probe = @(& $dest --version 2>$null)
      if ($LASTEXITCODE -eq 0 -and $probe.Count -gt 0) { $installedVersion = "$($probe[0])".Trim() }
    } catch { $installedVersion = "" }
    $ErrorActionPreference = "Stop"
  }
  if ($installedVersion -eq $Version) {
    Write-Host "Miravo $Version already installed at $dest"
  } else {

    try {
      $manifest = Invoke-RestMethod "$Registry/$PlatformPackage/$Version"
    } catch {
      Fail "Miravo $Version is not published for windows-x64." "Pick a published version from $VersionsUrl."
    }
    $integrity = [string]$manifest.dist.integrity
    if (-not $integrity.StartsWith("sha512-")) {
      Fail "the registry gave no sha512 checksum for $PlatformPackage@$Version." $Retry
    }

    $work = Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName())
    New-Item -ItemType Directory -Path $work | Out-Null
    $staged = $null
    try {
      Write-Host "Downloading Miravo $Version for windows-x64..."
      $tgz = Join-Path $work "package.tgz"
      try {
        Invoke-WebRequest -UseBasicParsing -Uri $manifest.dist.tarball -OutFile $tgz
      } catch {
        Fail "could not download $($manifest.dist.tarball): $($_.Exception.Message)" "Check your network and retry."
      }

      try {
        $bytes = [Convert]::FromBase64String($integrity.Substring(7))
      } catch {
        Fail "the registry gave an unreadable checksum for $PlatformPackage@$Version." $Retry
      }
      $expected = ([BitConverter]::ToString($bytes) -replace "-", "").ToLowerInvariant()
      $actual = (Get-FileHash -Algorithm SHA512 -Path $tgz).Hash.ToLowerInvariant()
      if ($expected -ne $actual) {
        Fail "checksum mismatch for $PlatformPackage@$Version. Nothing was installed." "The download is corrupt or was tampered with. $Retry"
      }

      $payloadDirs = @("console-dist", "nodesets")
      $entries = & $tar -tzf $tgz
      if ($LASTEXITCODE -ne 0) { Fail "could not inspect the download." $Retry }
      if ($entries | Where-Object { $_ -like "package/native/*" }) { $payloadDirs += "native" }
      $licenseFiles = @(@("LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md", "THIRD_PARTY_LICENSES.txt") | Where-Object { $entries -contains "package/$_" })
      $licenseTexts = [bool]($entries | Where-Object { $_ -like "package/licenses/*" })
      $extractPaths = @("package/miravo.exe") + @($payloadDirs | ForEach-Object { "package/$_" }) + @($licenseFiles | ForEach-Object { "package/$_" })
      if ($licenseTexts) { $extractPaths += "package/licenses" }
      & $tar -xzf $tgz -C $work @extractPaths
      if ($LASTEXITCODE -ne 0) { Fail "could not extract the download." "Retry; the download may be incomplete." }
      $source = Join-Path $work "package"
      foreach ($required in @("miravo.exe", "console-dist\index.html", "nodesets\Opc.Ua.NodeSet2.xml")) {
        if (-not (Test-Path (Join-Path $source $required))) {
          Fail "the download is missing $required. Nothing was installed." $Retry
        }
      }

      $bundle = Join-Path $work "licenses"
      New-Item -ItemType Directory -Path $bundle | Out-Null
      foreach ($file in $licenseFiles) { Move-Item -Path (Join-Path $source $file) -Destination $bundle }
      if ($licenseTexts) { Move-Item -Path (Join-Path $source "licenses") -Destination (Join-Path $bundle "licenses") }
      $payloadDirs += "licenses"

      New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
      $dest = Join-Path $InstallDir "miravo.exe"
      # Staged next to the old binary, so the final move is a same-volume rename.
      $staged = Join-Path $InstallDir ".miravo-$([IO.Path]::GetRandomFileName()).exe"
      Copy-Item -Path (Join-Path $source "miravo.exe") -Destination $staged
      # Windows PowerShell 5.1 turns redirected native stderr into errors, which
      # "Stop" would make fatal; only the exit code decides here.
      $ErrorActionPreference = "Continue"
      try {
        & $staged --version *> $null
        $runs = $LASTEXITCODE -eq 0
      } catch {
        $runs = $false
      }
      $ErrorActionPreference = "Stop"
      if (-not $runs) {
        Fail "the downloaded miravo does not run on this machine. Nothing was installed." "Install with npm (npm install -g $Package) or use the Docker image ghcr.io/litmusautomation/miravo."
      }

      # Swap console-dist, nodesets, native and licenses, keeping the old copies until the binary
      # is in place so a failure leaves the previous install working.
      $suffix = [IO.Path]::GetRandomFileName()
      $moved = @()
      try {
        foreach ($dir in $payloadDirs) {
          $current = Join-Path $InstallDir $dir
          if (Test-Path $current) {
            Move-Item -Path $current -Destination "$current.old-$suffix"
            $moved += $dir
          }
          $from = if ($dir -eq "licenses") { $bundle } else { Join-Path $source $dir }
          Move-Item -Path $from -Destination $current
        }
        Move-Item -Force -Path $staged -Destination $dest
      } catch {
        foreach ($dir in $payloadDirs) {
          $current = Join-Path $InstallDir $dir
          if ($moved -contains $dir) {
            Remove-Item -Recurse -Force -Path $current -ErrorAction SilentlyContinue
            Move-Item -Path "$current.old-$suffix" -Destination $current -ErrorAction SilentlyContinue
          }
        }
        Fail "could not replace the install in $InstallDir." "Stop any running miravo (miravo stop) and retry."
      }
      foreach ($dir in $moved) {
        Remove-Item -Recurse -Force -Path (Join-Path $InstallDir "$dir.old-$suffix") -ErrorAction SilentlyContinue
      }
    } finally {
      Remove-Item -Recurse -Force -Path $work -ErrorAction SilentlyContinue
      if ($staged) { Remove-Item -Force -Path $staged -ErrorAction SilentlyContinue }
    }

    Write-Host "Installed Miravo $Version to $dest"
  }

  $added = $false
  if ($env:MIRAVO_NO_MODIFY_PATH -eq "1") {
    Write-Host "User PATH left unchanged (MIRAVO_NO_MODIFY_PATH=1). Run miravo by its full path: $dest"
  } else {
    # The raw registry value: the Environment API would expand %VAR% entries
    # and save the user PATH as a plain string.
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Environment", $true)
    try {
      $userPath = [string]$key.GetValue("Path", "", [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      $entries = @($userPath -split ";" | Where-Object { $_ })
      # Entries may hold %VARS% or a trailing backslash; compare them expanded.
      $normalized = @($entries | ForEach-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd("\") })
      $added = $normalized -notcontains $InstallDir.TrimEnd("\")
      if ($added) {
        $kind = if ($userPath) { $key.GetValueKind("Path") } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
        $key.SetValue("Path", (($entries + $InstallDir) -join ";"), $kind)
      }
    } finally {
      $key.Close()
    }
  }
  if ($added) {
    # Setting a user variable through the Environment API announces the
    # change, so terminals opened from now on see the new PATH.
    $marker = "MIRAVO_INSTALL_$([IO.Path]::GetRandomFileName().Replace('.', ''))"
    [Environment]::SetEnvironmentVariable($marker, "1", "User")
    [Environment]::SetEnvironmentVariable($marker, $null, "User")
    Write-Host "Added $InstallDir to your user PATH. Open a new terminal to use miravo."
  }
  if ($env:MIRAVO_NO_MODIFY_PATH -ne "1" -and ($env:Path -split ";") -notcontains $InstallDir) {
    $env:Path = "$env:Path;$InstallDir"
  }

  $found = Get-Command miravo -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found -and $found.Source -ne $dest) {
    Write-Host ""
    Write-Host "Another miravo at $($found.Source) comes first on your PATH."
    Write-Host "If npm installed it, remove it with: npm rm -g $Package"
  }

  $skill = $env:MIRAVO_INSTALL_SKILL
  if (-not $skill -and [Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
    $answer = Read-Host "Install the Miravo skill for Claude Code / Codex? [Y/n]"
    $skill = if ($answer -eq "" -or $answer -match "^(y|yes)$") { "1" } else { "0" }
  }
  if ($skill -eq "1") {
    # Never --force here: a folder or link the user put at the Claude Code
    # path must surface instead of being replaced.
    & $dest skill install
    if ($LASTEXITCODE -ne 0) { Write-Host "Skill not installed: a folder or link is in the way at ~/.claude/skills/miravo, or the install failed. Run miravo skill install to see why; back up that folder before adding --force." }
  }

  Write-Host ""
  if ($env:MIRAVO_NO_MODIFY_PATH -eq "1") {
    Write-Host "Run: & `"$dest`" start -t smart-factory"
  } else {
    Write-Host "Run: miravo start -t smart-factory"
  }
}

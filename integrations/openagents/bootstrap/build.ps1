#requires -Version 7.2
# Build only the software for a new, local OpenAgents chat engine. No workspace lifecycle here.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Destination,
    [string]$Archive,
    [switch]$PrivatePython
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'OpenAgents chat requires Windows x64.'
}
$rev = '15476a6dc3a2fcb64313cae329a467915c919560'
$sha = '629DE42A261CB71302DF1832F62B36DA32FA536FE27067ED4C3349619F0A65E9'
$api = 'http://127.0.0.1:17832'
if ($Destination -notmatch '^[A-Za-z]:[\\/]' -or -not [IO.Path]::IsPathFullyQualified($Destination)) {
    throw 'Expected an absolute local destination.'
}
$dir = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($Destination))
if (Test-Path -LiteralPath $dir) { throw 'Expected a new destination. Existing contents were not touched.' }
$parent = [IO.Directory]::GetParent($dir)
if (-not $parent -or -not $parent.Exists) { throw 'Destination parent must exist.' }
for ($ancestor=$parent; $ancestor; $ancestor=$ancestor.Parent) {
    if ($ancestor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked install parent refused.' }
}
if ($Archive) { $Archive = (Get-Item -LiteralPath $Archive -ErrorAction Stop).FullName }
function Assert-CommandSuccess([string]$Action) {
    if ($LASTEXITCODE -ne 0) { throw "$Action failed ($LASTEXITCODE)." }
}
foreach ($dependency in 'node.exe','pnpm','uv.exe','tar.exe','curl.exe') {
    $null = Get-Command $dependency -CommandType Application,ExternalScript -ErrorAction Stop
}
$saved = @{}
function Set-BuildVariable([string]$Key,$Value) {
    if (-not $saved.ContainsKey($Key)) { $saved[$Key] = [Environment]::GetEnvironmentVariable($Key,'Process') }
    [Environment]::SetEnvironmentVariable($Key,$Value,'Process')
}
$tmpRoot = [IO.Path]::GetFullPath($env:TEMP)
$tmpName = 'ca-oa-'+[guid]::NewGuid().ToString('N').Substring(0,12)
$tmp = Join-Path $tmpRoot $tmpName
$null = New-Item -ItemType Directory -Path $tmp -ErrorAction Stop
try {
    foreach ($entry in [Environment]::GetEnvironmentVariables().Keys) {
        if ($entry -match '^(VITE_|NEXT_PUBLIC_|OPENAGENTS_|CROSS_AGENT_|CODEX_|OPENAI_|ANTHROPIC_|NPM_TOKEN|NODE_AUTH_TOKEN|NPM_CONFIG_.*AUTH|NODE_OPTIONS|UV_INDEX|UV_EXTRA_INDEX|UV_DEFAULT_INDEX|UV_FIND_LINKS|UV_PYTHON|VIRTUAL_ENV)') {
            Set-BuildVariable $entry $null
        }
    }
    Set-BuildVariable UV_CACHE_DIR (Join-Path $tmp 'uv')
    Set-BuildVariable UV_SYSTEM_CERTS 'true'
    Set-BuildVariable NODE_USE_SYSTEM_CA '1'
    Set-BuildVariable NEXT_TELEMETRY_DISABLED '1'
    Set-BuildVariable WORKSPACE_BUNDLE_COMMIT $rev
    Set-BuildVariable NODE_OPTIONS '--max-old-space-size=6144'
    Set-BuildVariable npm_config_cache (Join-Path $tmp 'npm')
    Set-BuildVariable npm_config_userconfig (Join-Path $tmp 'empty.npmrc')
    [IO.File]::WriteAllText($env:npm_config_userconfig,'')
    Push-Location -LiteralPath $tmp
    try {
        $tgz = Join-Path $tmp 'source.tgz'
        Write-Host 'Checking the pinned OpenAgents source archive...'
        if ($Archive) { [IO.File]::Copy($Archive,$tgz,$false) }
        else {
            curl.exe -q --proto '=https' --proto-redir '=https' -fsSL --connect-timeout 20 --max-time 600 --retry 3 --retry-all-errors "https://codeload.github.com/openagents-org/openagents/tar.gz/$rev" -o $tgz
            Assert-CommandSuccess 'OpenAgents source download'
        }
        if ((Get-FileHash -LiteralPath $tgz -Algorithm SHA256).Hash -ne $sha) { throw 'OpenAgents archive SHA256 mismatch.' }
        $prefix = "openagents-$rev"
        $backendFiles = 'app','openagents','registry','cloud_providers','requirements.txt','requirements.production.lock'
        $paths = @("$prefix/LICENSE","$prefix/workspace/frontend","$prefix/packages/agent-connector/package.json","$prefix/packages/agent-connector/src/workspace-client.js")
        foreach ($name in $backendFiles) { $paths += "$prefix/workspace/backend/$name" }
        tar.exe -xzf $tgz --strip-components 1 @paths
        Assert-CommandSuccess 'Source extraction'
        $front = Join-Path $tmp 'workspace/frontend'
        $back = Join-Path $tmp 'workspace/backend'
        $sdk = Join-Path $tmp 'packages/agent-connector'
        & (Join-Path $PSScriptRoot 'overlay.ps1') -Frontend $front
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'frontend.lock') -Destination (Join-Path $front 'pnpm-lock.yaml')
        Push-Location -LiteralPath $front
        try {
            Write-Host 'Restoring locked frontend dependencies and building OpenAgents...'
            pnpm install --frozen-lockfile --ignore-scripts "--store-dir=$tmp/store" --reporter=append-only
            Assert-CommandSuccess 'Frontend dependency installation'
            pnpm run build:desktop
            Assert-CommandSuccess 'Desktop frontend build'
        } finally { Pop-Location }
        $index = Join-Path $front 'dist-desktop/index.html'
        $html = [IO.File]::ReadAllText($index)
        if (!$html.Contains('https://workspace-endpoint.openagents.org') -or !$html.Contains('<head>')) { throw 'Unexpected desktop entry point.' }
        $html = $html.Replace('https://workspace-endpoint.openagents.org',$api).Replace('<head>','<head><meta name="color-scheme" content="only dark"><style>:root{color-scheme:only light}:root.dark,:root.oled{color-scheme:only dark}</style>')
        [IO.File]::WriteAllText($index,$html)
        $null = New-Item -ItemType Directory -Path $dir -ErrorAction Stop
        Copy-Item -LiteralPath (Join-Path $tmp 'LICENSE') -Destination $dir
        Copy-Item -LiteralPath (Join-Path $front 'dist-desktop') -Destination (Join-Path $dir 'web') -Recurse
        Copy-Item -LiteralPath $back -Destination (Join-Path $dir 'backend') -Recurse
        Copy-Item -LiteralPath $sdk -Destination (Join-Path $dir 'connector') -Recurse
        [IO.File]::WriteAllText((Join-Path $dir 'NOTICE.txt'),"OpenAgents https://github.com/openagents-org/openagents/tree/$rev`nCross-Agent modifies the frontend for local chat identity, icons, navigation and session storage.`n")
        Write-Host 'Installing isolated Python packages with verified wheel hashes...'
        $python = $null
        if (!$PrivatePython) {
            $python = uv.exe python find --no-config --no-python-downloads --system 'cpython-3.12-windows-x86_64-none' 2>$null
            if ($LASTEXITCODE -ne 0) { $python = $null }
        }
        if (!$python) {
            # uv creates a floating version alias (junction) alongside the real interpreter.
            # Keep both the alias and uv's lock files out of the managed installation.
            $private = Join-Path $tmp 'managed'
            uv.exe python install --no-config --no-bin --no-registry --install-dir $private 3.12
            Assert-CommandSuccess 'Private Python installation'
            $interpreters = @(Get-ChildItem -LiteralPath $private -Directory -Filter 'cpython-3.12.*-windows-x86_64-none')
            if ($interpreters.Count -ne 1 -or ($interpreters[0].Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw 'Unexpected private Python layout.'
            }
            $physical = $interpreters[0].FullName
            if (Get-ChildItem -LiteralPath $physical -Force -Recurse -Attributes ReparsePoint | Select-Object -First 1) {
                throw 'Unexpected link in Python installation.'
            }
            # python-build-standalone ships bytecode with build-time paths; install sources only.
            foreach ($file in [IO.Directory]::EnumerateFiles($physical,'*',[IO.SearchOption]::AllDirectories)) {
                $relative = [IO.Path]::GetRelativePath($physical,$file)
                if ($relative -match '(^|[\\/])__pycache__([\\/]|$)|\.pyc$') { continue }
                $out = [IO.Path]::Combine($dir,'python',$relative)
                $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($out))
                [IO.File]::Copy($file,$out,$false)
            }
            $python = Join-Path $dir 'python/python.exe'
        }
        $venv = Join-Path $dir 'venv'
        uv.exe venv --no-config --no-python-downloads --python $python --relocatable $venv
        Assert-CommandSuccess 'Python environment creation'
        $exe = Join-Path $venv 'Scripts/python.exe'
        uv.exe pip sync --no-config --python $exe --only-binary ':all:' --require-hashes --link-mode copy (Join-Path $PSScriptRoot 'backend.lock')
        Assert-CommandSuccess 'Python dependency installation'
        uv.exe pip check --no-config --python $exe
        Assert-CommandSuccess 'Python dependency verification'
        & $exe -I -B -c 'import fastapi, uvicorn, sqlalchemy, starlette'
        Assert-CommandSuccess 'Backend import'
        node.exe -e 'if (typeof require(process.argv[1]).WorkspaceClient !== "function") process.exit(1)' (Join-Path $dir 'connector/src/workspace-client.js')
        Assert-CommandSuccess 'Workspace connector import'
        if (Get-ChildItem -LiteralPath $dir -Force -Recurse -Attributes ReparsePoint | Select-Object -First 1) { throw 'Unexpected link in built engine.' }
        Write-Host 'OpenAgents engine built. No accounts, messages or workspace data were copied.'
    } finally { Pop-Location }
} finally {
    foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key,$saved[$key],'Process') }
    if ([IO.Path]::GetFullPath($tmp) -eq (Join-Path $tmpRoot $tmpName) -and
        $tmpName -match '^ca-oa-[a-f0-9]{12}$' -and !((Get-Item -LiteralPath $tmp -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction Continue
    }
}

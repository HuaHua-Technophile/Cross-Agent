# Source overlay for OpenAgents 15476a6dc3a2fcb64313cae329a467915c919560.
# Run against a fresh, verified extraction before the Vite desktop build.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Frontend)
$ErrorActionPreference = 'Stop'
if (-not [IO.Path]::IsPathFullyQualified($Frontend)) { throw 'Expected an absolute frontend directory.' }
$root = [IO.Path]::GetFullPath($Frontend)
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$hashes = [ordered]@{
    'components/agents/agent-avatar.tsx' = 'dae19ac41d14db93d31d2f56d564c7e56a2a615cae69473595142aadd84aae86'
    'lib/workspace-context.tsx' = 'b7832522c4b908f8715f4d0fbcdaebfa4401067b3bd44f0aba086e75664576aa'
    'lib/api.ts' = '4d1c23e193e956004693844d5fff616673e82e3823746dfe710509d78c81ae01'
    'lib/workspace-cookie.ts' = 'beae31285c45304ddde46a42aeacb0052d1a5ebfb1e8cad3e01bdfea83f53bda'
    'components/layout/wrapper.tsx' = '4b038781117fa2cf8ffe6f3b582b3a1719b64c350e66ada3a158fde998eb8b93'
}

# Validate all five originals before writing anything. Never patch an existing install.
$sources = @{}
foreach ($name in $hashes.Keys) {
    $file = Join-Path $root $name
    for ($item = $file; $item; $item = [IO.Path]::GetDirectoryName($item)) {
        if ([IO.File]::GetAttributes($item) -band [IO.FileAttributes]::ReparsePoint) {
            throw "Refusing a linked path for $name"
        }
    }
    $bytes = [IO.File]::ReadAllBytes($file)
    if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)) -ne $hashes[$name]) {
        throw "Unexpected OpenAgents source: $name. Verify the archive revision."
    }
    $sources[$name] = $utf8.GetString($bytes)
}

function Set-FrontendFragment([string]$Name, [string]$Before, [string]$After) {
    $text = $sources[$Name]
    $old = $Before.Replace("`r`n", "`n")
    $index = $text.IndexOf($old, [StringComparison]::Ordinal)
    if ($index -lt 0 -or $index -ne $text.LastIndexOf($old, [StringComparison]::Ordinal)) {
        throw "Missing or ambiguous OpenAgents source anchor in $Name"
    }
    $sources[$Name] = $text.Replace($old, $After.Replace("`r`n", "`n"))
}

Set-FrontendFragment 'components/agents/agent-avatar.tsx' '{isYumi(name) ? (' @'
{['workbuddy', 'raccoon', 'codex'].includes(name) ? (
          <img src={`/cross-agent/icons/${name}.svg`} alt={name} width={size} height={size}
            className="size-full object-contain" draggable={false}
            style={name === 'codex' ? { backgroundColor: '#fff', padding: 2 } : undefined} />
        ) : isYumi(name) ? (
'@

# Keep a consistent single-operator identity, with normal server-side authorization.
Set-FrontendFragment 'lib/workspace-context.tsx' @'
    const id = stored?.id || (typeof window !== 'undefined' ? generateUserId() : '');
    return { id, name: stored?.name || '', isAuthenticated: false };
'@ @'
    return { id: 'operator@local.invalid', name: stored?.name || 'local', isAuthenticated: false };
'@
Set-FrontendFragment 'lib/api.ts' @'
    const event = await this.sendEvent({
      type: 'network.channel.create',
'@ @'
    opts = { ...opts, creatorId: 'operator@local.invalid' };
    const event = await this.sendEvent({
      type: 'network.channel.create',
'@
Set-FrontendFragment 'lib/api.ts' @'
    return this.sendEvent({
      idempotencyKey,
      type: 'workspace.message.posted',
      source: `human:${senderId || senderName}`,
'@ @'
    senderId = 'operator@local.invalid';
    return this.sendEvent({
      idempotencyKey,
      type: 'workspace.message.posted',
      source: `human:${senderId || senderName}`,
'@

# The credential belongs to this tab and origin. Never share it across local ports.
$sources['lib/workspace-cookie.ts'] = @'
export function setWorkspaceCookie(slug: string, token: string) {
  if (typeof window !== 'undefined') sessionStorage.setItem('caChat', JSON.stringify({ slug, token }));
}
export function clearWorkspaceCookie() {
  if (typeof window !== 'undefined') sessionStorage.removeItem('caChat');
}
export function readWorkspaceCookie(workspaceId?: string): { slug: string; token: string } | null {
  try {
    const value = JSON.parse(sessionStorage.getItem('caChat') || 'null');
    if (!value || typeof value.slug !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(value.slug)
      || typeof value.token !== 'string' || !value.token.trim()
      || (workspaceId !== undefined && value.slug !== workspaceId)) return null;
    return { slug: value.slug, token: value.token };
  } catch { return null; }
}
'@
Set-FrontendFragment 'components/layout/wrapper.tsx' 'if (loading || workspaceLoadError || desktopHost()) return;' "if (loading || workspaceLoadError || desktopHost() || window.location.hash.startsWith('#/')) return;"

foreach ($name in $hashes.Keys) {
    $text = "// Modified by Cross-Agent for a local OpenAgents desktop workspace. See upstream LICENSE.`n" + $sources[$name]
    [IO.File]::WriteAllText((Join-Path $root $name), $text.Replace("`r`n", "`n"), $utf8)
}

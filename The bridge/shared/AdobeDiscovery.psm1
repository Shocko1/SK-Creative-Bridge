function Get-SKAdobeHost {
    param([ValidateSet('pr','ae','me')][string]$App,[string]$Version,[switch]$Select)
    $node = Join-Path $PSScriptRoot '..\..\Tools\In use\Node\node.exe'
    if (!(Test-Path -LiteralPath $node)) { $node = 'node.exe' }
    $options = @()
    if ($App) { $options += @('--app',$App) }
    if ($Select) { $options += '--select' }
    if ($Version) { $options += @('--version',$Version) }
    $raw = & $node (Join-Path $PSScriptRoot 'adobe-discovery.cjs') @options
    if ($LASTEXITCODE) { throw 'No unambiguous supported Adobe editor' }
    $raw | ConvertFrom-Json
}
Export-ModuleMember -Function Get-SKAdobeHost

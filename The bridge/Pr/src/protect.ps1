param([ValidateSet('seal','open')][string]$Mode)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
try {
  if($Mode -eq 'seal'){
    $result=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  } else {
    $result=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  }
  [Console]::Out.Write([Convert]::ToBase64String($result))
} finally {
  [Array]::Clear($bytes,0,$bytes.Length)
  if ($result) { [Array]::Clear($result,0,$result.Length) }
}

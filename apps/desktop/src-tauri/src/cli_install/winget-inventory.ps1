$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$package = '__PACKAGE__'
$entries = New-Object System.Collections.Generic.List[object]
$roots = @(
    @{ Hive = [Microsoft.Win32.RegistryHive]::CurrentUser; View = [Microsoft.Win32.RegistryView]::Registry64; Scope = 'user'; Bits = '64' },
    @{ Hive = [Microsoft.Win32.RegistryHive]::LocalMachine; View = [Microsoft.Win32.RegistryView]::Registry64; Scope = 'machine'; Bits = '64' },
    @{ Hive = [Microsoft.Win32.RegistryHive]::LocalMachine; View = [Microsoft.Win32.RegistryView]::Registry32; Scope = 'machine'; Bits = '32' }
)
foreach ($root in $roots) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($root.Hive, $root.View)
    try {
        $uninstall = $base.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Uninstall', $false)
        if ($null -eq $uninstall) { continue }
        try {
            foreach ($name in $uninstall.GetSubKeyNames()) {
                $key = $uninstall.OpenSubKey($name, $false)
                if ($null -eq $key) { throw 'Package registration changed during query' }
                try {
                    $id = [string]$key.GetValue('WinGetPackageIdentifier', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
                    if ($id -cne $package -and -not $name.StartsWith($package + '_', [System.StringComparison]::OrdinalIgnoreCase)) { continue }
                    if ($entries.Count -ge 16) { throw 'Too many package entries' }
                    $record = [ordered]@{ scope = $root.Scope; view = $root.Bits; productCode = $name; package = $id }
                    $fields = [ordered]@{
                        source = 'WinGetSourceIdentifier'; installerType = 'WinGetInstallerType'; version = 'DisplayVersion'; installedAt = 'InstallDate';
                        location = 'InstallLocation'; target = 'TargetFullPath'; link = 'SymlinkFullPath'; sha256 = 'SHA256'
                    }
                    foreach ($field in $fields.Keys) {
                        $record[$field] = [string]$key.GetValue($fields[$field], '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
                    }
                    $record.sha256 = $record.sha256.ToLowerInvariant()
                    $record.actualSha256 = $null
                    if ($record.target -and [System.IO.File]::Exists($record.target)) {
                        $record.actualSha256 = (Get-FileHash -LiteralPath $record.target -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
                    }
                    $entries.Add([pscustomobject]$record)
                } finally { $key.Dispose() }
            }
        } finally { $uninstall.Dispose() }
    } finally { $base.Dispose() }
}
@{ schema = 1; entries = @($entries.ToArray()) } | ConvertTo-Json -Depth 4 -Compress

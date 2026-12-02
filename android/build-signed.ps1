#Requires -Version 7.0
param(
    [Parameter(Mandatory)][string]$Keystore,
    [Parameter(Mandatory)][string]$BundletoolJar,
    [string]$ProtectedPasswordFile,
    [string]$ProjectDir = (Join-Path $PSScriptRoot '../.cache/android/project'),
    [string]$OutputDir = (Join-Path $PSScriptRoot '../.cache/android/signed')
)

$ErrorActionPreference = 'Stop'
$NativeCommandUseErrorActionPreference = $false

function Invoke-AndroidTool {
    param([string]$ToolPath, [string[]]$ToolArguments)
    & $ToolPath @ToolArguments
    if ($LASTEXITCODE -ne 0) { throw "$(Split-Path $ToolPath -Leaf) failed with exit code $LASTEXITCODE." }
}

$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$project = (Resolve-Path -LiteralPath $ProjectDir).Path
$output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDir)
$key = Get-Item -LiteralPath $Keystore
$keyRelativePath = [IO.Path]::GetRelativePath($repo, $key.FullName)
if ($key.PSIsContainer -or $key.Extension -ne '.p12' -or
    (-not [IO.Path]::IsPathRooted($keyRelativePath) -and $keyRelativePath -notmatch '^\.\.([\/\\]|$)')) {
    throw 'Supply the dedicated Xprout PKCS12 (.p12) upload keystore outside the repository.'
}
if (Test-Path -LiteralPath $output) { throw 'Signing output already exists. Choose a new output directory.' }

$config = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'release.config.json') -Raw | ConvertFrom-Json
if ($config.certificateRoles.upload.Count -eq 0) {
    throw 'Register the public Xprout upload certificate SHA-256 in release.config.json before signing.'
}
$report = Get-Content -LiteralPath (Join-Path $project 'generation-report.json') -Raw | ConvertFrom-Json
if ($report.packageId -ne $config.packageId -or $report.siteOrigin -ne $config.siteOrigin -or
    $report.versionName -ne $config.appVersionName -or $report.versionCode -ne $config.appVersionCode -or
    $report.minSdk -ne $config.minSdkVersion -or $report.targetSdk -ne $config.targetSdkVersion -or
    $report.compileSdk -ne $config.targetSdkVersion -or $report.unsignedProject -ne $true) {
    throw 'Generate a fresh unsigned Xprout project with the current release configuration.'
}

$bundletool = (Resolve-Path -LiteralPath $BundletoolJar).Path
$tools = Get-Content -LiteralPath (Join-Path $env:USERPROFILE '.bubblewrap/config.json') -Raw | ConvertFrom-Json
$java = Join-Path $tools.jdkPath 'bin/java.exe'
$jarsigner = Join-Path $tools.jdkPath 'bin/jarsigner.exe'
$keytool = Join-Path $tools.jdkPath 'bin/keytool.exe'
$buildTools = Join-Path $tools.androidSdkPath 'build-tools/36.1.0'
$zipalign = Join-Path $buildTools 'zipalign.exe'
$apksigner = Join-Path $buildTools 'lib/apksigner.jar'
foreach ($tool in @($java, $jarsigner, $keytool, $zipalign, $apksigner)) {
    if (-not (Test-Path -LiteralPath $tool -PathType Leaf)) { throw "Missing Android tool: $tool" }
}

$envNames = @('JAVA_HOME', 'ANDROID_HOME', 'NoDefaultCurrentDirectoryInExePath', 'XPROUT_ANDROID_STORE_PASSWORD')
$prior = @{}
foreach ($name in $envNames) { $prior[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }

try {
    [Environment]::SetEnvironmentVariable('JAVA_HOME', $tools.jdkPath, 'Process')
    [Environment]::SetEnvironmentVariable('ANDROID_HOME', $tools.androidSdkPath, 'Process')
    [Environment]::SetEnvironmentVariable('NoDefaultCurrentDirectoryInExePath', $null, 'Process')
    [Environment]::SetEnvironmentVariable('XPROUT_ANDROID_STORE_PASSWORD', $null, 'Process')
    Push-Location $project
    try {
        Invoke-AndroidTool (Join-Path $project 'gradlew.bat') @(
            '--no-daemon', '--max-workers=1', '-Dorg.gradle.jvmargs=-Xmx768m -Dfile.encoding=UTF-8',
            ':app:bundleRelease', ':app:assembleRelease'
        )
    } finally { Pop-Location }

    $unsignedBundle = Join-Path $project 'app/build/outputs/bundle/release/app-release.aab'
    $unsignedApk = Join-Path $project 'app/build/outputs/apk/release/app-release-unsigned.apk'
    foreach ($artifact in @($unsignedBundle, $unsignedApk)) {
        if (-not (Test-Path -LiteralPath $artifact -PathType Leaf)) { throw "Missing unsigned Android artifact: $artifact" }
    }
    $manifestText = Invoke-AndroidTool $java @('-jar', $bundletool, 'dump', 'manifest', "--bundle=$unsignedBundle")
    $manifest = ([xml]($manifestText -join "`n")).DocumentElement
    $androidNamespace = 'http://schemas.android.com/apk/res/android'
    if ($manifest.GetAttribute('package') -ne $config.packageId -or
        $manifest.GetAttribute('versionCode', $androidNamespace) -ne [string]$config.appVersionCode -or
        $manifest.GetAttribute('versionName', $androidNamespace) -ne $config.appVersionName) {
        throw 'The built Android bundle does not match the Xprout package and version.'
    }

    if ($ProtectedPasswordFile) {
        $passwordFile = (Resolve-Path -LiteralPath $ProtectedPasswordFile).Path
        $passwordRelativePath = [IO.Path]::GetRelativePath($repo, $passwordFile)
        if (-not [IO.Path]::IsPathRooted($passwordRelativePath) -and $passwordRelativePath -notmatch '^\.\.([\/\\]|$)') {
            throw 'The protected signing password must be outside the repository.'
        }
        $securePassword = (Get-Content -LiteralPath $passwordFile -Raw).Trim() | ConvertTo-SecureString
    } else {
        $securePassword = Read-Host 'Enter the Xprout upload keystore password' -AsSecureString
    }
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    try {
        [Environment]::SetEnvironmentVariable('XPROUT_ANDROID_STORE_PASSWORD',
            [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr), 'Process')
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
        $securePassword.Dispose()
    }

    $keyDetails = Invoke-AndroidTool $keytool @('-J-Duser.language=en', '-J-Duser.country=US', '-list', '-v',
        '-storetype', 'PKCS12', '-keystore', $key.FullName, '-storepass:env', 'XPROUT_ANDROID_STORE_PASSWORD', '-alias', 'upload')
    $fingerprint = [regex]::Match(($keyDetails -join "`n"), '(?im)^\s*SHA256:\s*((?:[A-F0-9]{2}:){31}[A-F0-9]{2})\s*$').Groups[1].Value
    if (!$fingerprint -or $config.certificateRoles.upload -notcontains $fingerprint) {
        throw 'The keystore does not match the configured Xprout upload certificate.'
    }

    New-Item -Path $output -ItemType Directory | Out-Null
    $aab = Join-Path $output 'app-release.aab'
    $apk = Join-Path $output 'app-release.apk'
    $aligned = Join-Path $output 'app-aligned-unsigned.apk'
    Invoke-AndroidTool $jarsigner @('-storetype', 'PKCS12', '-keystore', $key.FullName,
        '-storepass:env', 'XPROUT_ANDROID_STORE_PASSWORD', '-signedjar', $aab, $unsignedBundle, 'upload')
    Invoke-AndroidTool $zipalign @('-p', '4', $unsignedApk, $aligned)
    Invoke-AndroidTool $java @('-jar', $apksigner, 'sign', '--ks', $key.FullName, '--ks-type', 'PKCS12',
        '--ks-key-alias', 'upload', '--ks-pass', 'env:XPROUT_ANDROID_STORE_PASSWORD', '--out', $apk, $aligned)
    [Environment]::SetEnvironmentVariable('XPROUT_ANDROID_STORE_PASSWORD', $null, 'Process')
    [IO.File]::Delete($aligned)

    Invoke-AndroidTool $java @('-jar', $bundletool, 'validate', "--bundle=$aab")
    Invoke-AndroidTool $jarsigner @('-verify', $aab)
    Invoke-AndroidTool $java @('-jar', $apksigner, 'verify', '--verbose', '--print-certs', $apk)
    $artifacts = foreach ($file in @($aab, $apk)) {
        @{ file = $file; bytes = (Get-Item -LiteralPath $file).Length; sha256 = (Get-FileHash -LiteralPath $file).Hash }
    }
    @{
        packageId = $report.packageId
        versionName = $report.versionName
        versionCode = $report.versionCode
        uploadCertificateSha256 = $fingerprint
        signed = $true
        uploaded = $false
        artifacts = @($artifacts)
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $output 'signed-release.json') -Encoding utf8NoBOM
} finally {
    foreach ($name in $envNames) { [Environment]::SetEnvironmentVariable($name, $prior[$name], 'Process') }
}

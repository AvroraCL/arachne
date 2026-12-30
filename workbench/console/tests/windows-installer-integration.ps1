param(
    [Parameter(Mandatory = $true)][string]$Installer,
    [Parameter(Mandatory = $true, ParameterSetName = 'Portable')][string]$PortableExecutable,
    [Parameter(Mandatory = $true, ParameterSetName = 'Original')][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExecutableSha256,
    [Parameter(Mandatory = $true, ParameterSetName = 'Original')][ValidatePattern('^[a-fA-F0-9]{40}$')][string]$SourceCommit
)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') {
    throw 'Run installer acceptance in a fresh Windows CI account'
}

$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Arachne'
if (Test-Path -LiteralPath $uninstallKey) { throw 'The test account already has Arachne installed' }
$root = Join-Path $env:RUNNER_TEMP ('阿拉克涅 安装验收 ' + [guid]::NewGuid())
$app = Join-Path $root '应用 文件'
$profile = Join-Path $root '工程 数据'
$executable = Join-Path $app 'Arachne.exe'
$uninstaller = Join-Path $app 'Uninstall.exe'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Arachne 阿拉克涅\Arachne 阿拉克涅.lnk'
New-Item -ItemType Directory -Path $root | Out-Null

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

public static class ShortcutPath {
    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellLinkW {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int capacity, IntPtr data, uint flags);
    }
    public static string Read(string link) {
        var instance = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("00021401-0000-0000-C000-000000000046")));
        try {
            ((IPersistFile)instance).Load(link, 0);
            var target = new StringBuilder(260);
            ((IShellLinkW)instance).GetPath(target, target.Capacity, IntPtr.Zero, 0);
            return target.ToString();
        } finally { Marshal.FinalReleaseComObject(instance); }
    }
}

public static class ShellIcon {
    private const uint IMAGE_ICON = 1;
    private const uint LR_LOADFROMFILE = 0x10;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr LoadImage(IntPtr module, string path, uint type, int width, int height, uint flags);
    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr icon);

    public static void Verify(string path, int size) {
        var icon = LoadImage(IntPtr.Zero, path, IMAGE_ICON, size, size, LR_LOADFROMFILE);
        if (icon == IntPtr.Zero) throw new InvalidOperationException("Cannot load installed " + size + "px icon");
        DestroyIcon(icon);
    }
}
'@

function Install-Arachne {
    # NSIS consumes the remainder of the command line as the unquoted path.
    $result = Start-Process -FilePath $Installer -ArgumentList "/S /D=$app" -Wait -PassThru
    if ($result.ExitCode -ne 0) { throw "Installer exited with $($result.ExitCode)" }
    if (!(Test-Path -LiteralPath $executable) -or !(Test-Path -LiteralPath $uninstaller)) {
        throw 'The installer did not publish the executable and uninstaller'
    }
}

try {
    Install-Arachne
    if ($PortableExecutable) {
        $ExecutableSha256 = (Get-FileHash -LiteralPath $PortableExecutable -Algorithm SHA256).Hash
    }
    if ((Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash -ne $ExecutableSha256) {
        throw 'The installed executable differs from the verified portable bundle'
    }
    if ($SourceCommit) {
        $build = Get-Content -LiteralPath (Join-Path $app 'resources\build-info.json') -Raw | ConvertFrom-Json
        if ($build.platform -ne 'windows-x64' -or $build.sourceCommit -ne $SourceCommit -or $build.sourceDirty -ne $false) {
            throw 'Unexpected installed platform or source revision'
        }
        Write-Host "PASS installed $($build.version) from $SourceCommit, build $($build.buildId), executable SHA256 $ExecutableSha256"
    }
    if ((Get-ItemProperty -LiteralPath $uninstallKey).InstallLocation -ne $app) {
        throw 'The Windows uninstall entry points to a different folder'
    }
    if ((Get-ItemProperty -LiteralPath $uninstallKey).DisplayName -cne 'Arachne 阿拉克涅') {
        throw 'The Windows uninstall entry does not preserve the Chinese product name'
    }
    if (!(Test-Path -LiteralPath $shortcut)) { throw 'The Start menu shortcut is missing' }
    $target = [ShortcutPath]::Read($shortcut)
    if ($target -ne $executable) { throw "The Start menu shortcut points to '$target', expected '$executable'" }
    Write-Host 'PASS installer, Chinese install location, executable hash and Start menu shortcut'

    $classes = 'HKCU:\Software\Classes'
    $association = (Get-Item -LiteralPath "$classes\.arcd").GetValue('')
    $openCommand = (Get-Item -LiteralPath "$classes\Arachne.Project\shell\open\command").GetValue('')
    if ($association -ne 'Arachne.Project' -or $openCommand -ne ('"' + $executable + '" "%1"')) {
        throw 'Invalid .arcd file association'
    }
    if (!(Test-Path -LiteralPath (Join-Path $app 'resources\app\arcd-document.ico'))) {
        throw 'Missing .arcd document icon'
    }
    $cli = Join-Path $app 'bin\arachne.exe'
    $cliData = Join-Path $profile 'CLI Test Data'
    New-Item -Path $cliData -ItemType Directory -Force | Out-Null
    $listed = & $cli project list --data-dir $cliData --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $null -eq $listed.projects -or $listed.projects.Count -ne 0) {
        throw 'Installed native CLI could not open an empty data directory'
    }
    $sourceFile = Join-Path $cliData '面板源稿.json'
    $archive = Join-Path $cliData 'Panel artwork.arcd'
    & $cli project create --file $sourceFile --name Panel --json | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Installed CLI could not create the source' }
    & $cli part add --file $sourceFile --name Panel --shape cube --json | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Installed CLI could not create the panel' }
    & $cli project save --file $sourceFile --output $archive --json | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Installed CLI could not locate its archive worker' }
    $revised = Join-Path $cliData 'Panel shifted.zip'
    $receipt = & $cli part transform --archive $archive --output $revised --name Panel --translate=0.01,0,0 --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$receipt.verification.reopened -or $receipt.verification.positions[0].worldDelta[0] -ne 0.01) {
        throw 'Installed CLI could not confirm the saved world translation'
    }
    $opened = & $cli project open $archive --data-dir $cliData --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$opened.project) { throw 'Installed CLI could not restore the ZIP' }
    $parts = & $cli part list --project $opened.project --data-dir $cliData --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $parts.partCount -ne 1 -or $parts.parts[0].name -cne 'Panel') {
        throw 'Reopened archive has no editable panel'
    }
    Write-Host 'PASS installed CLI used bundled workers and reopened its artwork'
    $resources = Join-Path $app 'resources'
    $icon = Join-Path $resources 'app\arachne.ico'
    if ((Get-ItemProperty -LiteralPath $uninstallKey).DisplayIcon -ne $icon) {
        throw 'The Windows uninstall entry points to a different icon'
    }
    foreach ($size in 16,20,24,28,32,36,40,48,64,128,256) { [ShellIcon]::Verify($icon, $size) }
    $version = (Get-Item -LiteralPath $executable).VersionInfo
    if ($version.ProductName -cne 'Arachne 阿拉克涅' -or $version.FileVersion -ne (Get-ItemProperty -LiteralPath $uninstallKey).DisplayVersion) {
        throw 'Executable branding does not match the installed product'
    }
    Write-Host 'PASS Windows loaded the desktop icon and recognized the product version'
    if (Test-Path -LiteralPath (Join-Path $resources 'runtime\python')) {
        throw 'The installer unexpectedly bundled a standalone Python runtime'
    }
    # Only download the pinned release on explicitly requested upgrade runs.
    if ($PortableExecutable -and (git log -1 --format=%s).Contains('[test-upgrade]')) {
        $baseZip = Join-Path $root 'baseline.zip'
        $baseline = Join-Path $root 'baseline'
        curl.exe --fail --location --retry 3 --output $baseZip 'https://github.com/AvroraCL/arachne/releases/download/v0.2.0/Arachne-0.2.0-windows-x64.zip'
        if ($LASTEXITCODE -ne 0) { throw 'Unable to download the 0.2.0 baseline' }
        if ((Get-FileHash -LiteralPath $baseZip -Algorithm SHA256).Hash -ne '71f956c74b135b312822f03ad7f0429f69e65e6524459014f0ebf0f69ee32d80') {
            throw '0.2.0 baseline checksum mismatch'
        }
        python -m zipfile -e $baseZip $baseline
        if ($LASTEXITCODE -ne 0) { throw 'Unable to extract the 0.2.0 baseline' }
        $old = Get-ChildItem -LiteralPath $baseline -Directory | Select-Object -First 1
        node tests/update-release-rehearsal.mjs (Join-Path $old.FullName 'resources') $resources
        if ($LASTEXITCODE -ne 0) { throw 'Windows update rehearsal failed' }
    }
    $env:ARACHNE_PAINT_KERNEL = Join-Path $resources 'workspace\workbench\console\arachne_paint.dll'
    try {
        $paintTools = Join-Path (Split-Path $env:ARACHNE_PAINT_KERNEL) 'arachne-paint-tools.exe'
        if (!(Test-Path -LiteralPath $paintTools)) { throw 'The installed Rust workbench tools are missing' }
        $env:ARACHNE_PAINT_TOOLS = $paintTools
        node --test tests/service-owner.test.mjs tests/owned-worker.test.mjs
        if ($LASTEXITCODE -ne 0) { throw 'The installed workbench process ownership checks failed' }
        & $paintTools check-runtime $env:ARACHNE_PAINT_KERNEL (Join-Path $resources 'runtime\browser\chrome-headless-shell.exe')
        if ($LASTEXITCODE -ne 0) { throw 'The installed drawing kernel cannot load' }
        node --test tests/font-metadata.test.mjs
        if ($LASTEXITCODE -ne 0) { throw 'The installed native font metadata or text rendering checks failed' }
        node --test '--test-name-pattern=^native (affine tiles|selection transforms|gray PNG|document PNG|document raster|document EXR|bicubic resize|clone stages|repair stages|edge inspection|source planes|document framing|brush and move tiles|layer coverage|bucket|preview framing|word-aligned CCITT)' tests/image-creative-pixels.test.mjs
        if ($LASTEXITCODE -ne 0) { throw 'The installed drawing kernels failed pixel or preview compatibility checks' }
    } finally {
        Remove-Item Env:ARACHNE_PAINT_TOOLS, Env:ARACHNE_PAINT_KERNEL -ErrorAction SilentlyContinue
    }

    $env:ARACHNE_DESKTOP_TEST_PROFILE = $profile
    node tests/windows-desktop-integration.mjs $executable
    if ($LASTEXITCODE -ne 0) { throw 'The installed application failed desktop acceptance' }

    # Exercise the shared workbench and disk format with a separate project.
    # The installed-window checks above keep using their own native profile.
    if ($env:ARACHNE_DESKTOP_SCREENSHOTS) {
        $env:ARACHNE_PRODUCTION_SCREENSHOTS = Join-Path $env:ARACHNE_DESKTOP_SCREENSHOTS 'production'
    }
    # The cross-build check has no Windows source build. Run the shared workflow
    # against the same installed tools and browser that we just exercised.
    $env:ARACHNE_PAINT_KERNEL = Join-Path $resources 'workspace\workbench\console\arachne_paint.dll'
    $env:ARACHNE_BROWSER = Join-Path $resources 'runtime\browser\chrome-headless-shell.exe'
    try {
        node tests/production-workflow-integration.mjs $resources
        if ($LASTEXITCODE -ne 0) { throw 'The material, drawing and portable export workflow failed' }
    } finally {
        Remove-Item Env:ARACHNE_PAINT_KERNEL, Env:ARACHNE_BROWSER -ErrorAction SilentlyContinue
    }

    $settings = Join-Path $profile 'desktop.json'
    $projectId = (Get-Content -LiteralPath $settings -Raw | ConvertFrom-Json).project
    $project = Join-Path $profile "data\projects\$projectId\project.json"
    $savedSettings = (Get-FileHash -LiteralPath $settings).Hash
    $savedProject = (Get-FileHash -LiteralPath $project).Hash
    Install-Arachne
    if ((Get-FileHash -LiteralPath $settings).Hash -ne $savedSettings -or
        (Get-FileHash -LiteralPath $project).Hash -ne $savedProject) {
        throw 'Reinstall changed the existing project or desktop settings'
    }

    $result = Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait -PassThru
    if ($result.ExitCode -ne 0 -or (Test-Path -LiteralPath $executable) -or
        (Test-Path -LiteralPath $uninstallKey) -or (Test-Path -LiteralPath $shortcut)) {
        throw 'Uninstall left the program or its Windows entries installed'
    }
    if ((Get-FileHash -LiteralPath $settings).Hash -ne $savedSettings -or
        (Get-FileHash -LiteralPath $project).Hash -ne $savedProject) {
        throw 'Uninstall changed the existing project or desktop settings'
    }
    if (Test-Path -LiteralPath "$classes\Arachne.Project") { throw 'Uninstall left the .arcd handler installed' }
    Write-Host 'PASS reinstall and uninstall preserve the project and desktop settings'
} finally {
    Remove-Item Env:ARACHNE_DESKTOP_TEST_PROFILE -ErrorAction SilentlyContinue
    Remove-Item Env:ARACHNE_PRODUCTION_SCREENSHOTS -ErrorAction SilentlyContinue
}

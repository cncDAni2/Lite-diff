# LiteDiff.exe készítése (egyetlen fájl) a dist mappába.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$py = Join-Path $root '.venv\Scripts\python.exe'
& $py -c "import PyInstaller" 2>$null; if ($LASTEXITCODE -ne 0) { & $py -m pip install -q pyinstaller }
& $py -m PyInstaller --noconfirm --onefile --windowed --name LiteDiff `
    --icon (Join-Path $root 'litediff\web\litediff.ico') `
    --add-data "$(Join-Path $root 'litediff\web');litediff\web" `
    --add-data "$(Join-Path $root 'LICENSE');." --add-data "$(Join-Path $root 'THIRD_PARTY_NOTICES.md');." `
    --exclude-module PIL --exclude-module pytest --exclude-module _pytest --exclude-module tkinter `
    --exclude-module setuptools --exclude-module pkg_resources --exclude-module packaging --exclude-module wheel --exclude-module pip --exclude-module unittest --exclude-module pydoc --exclude-module doctest --exclude-module xmlrpc `
    --distpath (Join-Path $root 'dist') --workpath (Join-Path $root 'build\work') --specpath (Join-Path $root 'build') `
    (Join-Path $root 'LiteDiff.pyw')
Get-Item (Join-Path $root 'dist\LiteDiff.exe') | ForEach-Object { '{0} – {1:N1} MB' -f $_.FullName, ($_.Length / 1MB) }

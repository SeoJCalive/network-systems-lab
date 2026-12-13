"""Build the portable Windows x64 folder and zip from the repository root."""
import platform
import shutil
import subprocess
import sys
from pathlib import Path

from nw_sim import __version__

if sys.platform != 'win32' or platform.machine() != 'AMD64' or sys.maxsize <= 2**32:
    sys.exit('Use 64-bit Python on Windows x64.')

name = 'NetworkSystemsLab'
version = (*map(int, __version__.split('.')), 0)
resource = Path('build/version.txt').resolve()
resource.parent.mkdir(exist_ok=True)
resource.write_text(f"""VSVersionInfo(
    ffi=FixedFileInfo(filevers={version}, prodvers={version}, fileType=1),
    kids=[StringFileInfo([StringTable('040904B0', [
        StringStruct('ProductName', 'Network Systems Lab'),
        StringStruct('FileDescription', 'Network Systems Lab'),
        StringStruct('FileVersion', '{__version__}'),
        StringStruct('ProductVersion', '{__version__}')])]),
        VarFileInfo([VarStruct('Translation', [1033, 1200])])])
""", encoding='utf-8')
subprocess.run([
    sys.executable, '-m', 'PyInstaller', '--noconfirm', '--clean', '--onedir', '--windowed',
    '--name', name, '--specpath', 'build', '--noupx',
    '--version-file', str(resource),
    '--add-data', f'{Path("web_ui/static").resolve()}:web_ui/static',
    '--add-data', f'{Path("scenarios").resolve()}:scenarios',
    '--add-data', f'{Path(sys.base_prefix) / "LICENSE.txt"}:.',
    '--recursive-copy-metadata', 'pywebview', 'desktop.py',
], check=True)
shutil.make_archive(f'dist/{name}-{__version__}-windows-x64', 'zip', 'dist', name)

"""Build the portable Windows x64 folder and zip from the repository root."""
import platform
import shutil
import subprocess
import sys
from pathlib import Path

if sys.platform != 'win32' or platform.machine() != 'AMD64' or sys.maxsize <= 2**32:
    sys.exit('Use 64-bit Python on Windows x64.')

name = 'NetworkSystemsLab'
subprocess.run([
    sys.executable, '-m', 'PyInstaller', '--noconfirm', '--clean', '--onedir', '--windowed',
    '--name', name, '--specpath', 'build', '--noupx',
    '--add-data', f'{Path("web_ui/static").resolve()}:web_ui/static',
    '--add-data', f'{Path("scenarios").resolve()}:scenarios',
    '--add-data', f'{Path(sys.base_prefix) / "LICENSE.txt"}:.',
    '--recursive-copy-metadata', 'pywebview', 'desktop.py',
], check=True)
shutil.make_archive(f'dist/{name}-windows-x64', 'zip', 'dist', name)

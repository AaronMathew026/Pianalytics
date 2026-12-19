# PyInstaller spec for the desktop app: one folder with Pianalytics.exe, the server and the built web app.
#   pyinstaller packaging/windows/pianalytics.spec --noconfirm   (from the repository root, after `npm run build` in web)
# Built for Windows by .github/workflows/release.yml; it also builds on Linux, which is how the spec is tested.
import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules

ROOT = Path(SPECPATH).resolve().parents[1]
WEB = ROOT / "web" / "dist"
assert (WEB / "index.html").exists(), "build the web app first: cd web && npm ci && npm run build"

hidden = (collect_submodules("uvicorn") + collect_submodules("websockets") + collect_submodules("pianalytics")
          + ["mido.backends.rtmidi", "rtmidi", "multipart", "python_multipart"])

a = Analysis(
    [str(ROOT / "packaging" / "windows" / "launch.py")],
    pathex=[str(ROOT / "server")],
    datas=[(str(WEB), "web/dist")],
    hiddenimports=hidden,
    excludes=["tkinter", "pytest", "playwright", "numpy", "soundfile"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="Pianalytics",
    icon=str(ROOT / "packaging" / "windows" / "pianalytics.ico"),
    console=False,  # a windowed app: output goes to desktop.log in the data folder
    version=str(ROOT / "packaging" / "windows" / "version_info.txt") if sys.platform == "win32" else None,
)
coll = COLLECT(exe, a.binaries, a.datas, name="Pianalytics")

"""Print the app version (from server/pyproject.toml), or write the Windows version resource.

    python packaging/version.py                 -> 2.2.0
    python packaging/version.py --win-resource  -> writes packaging/windows/version_info.txt
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def version() -> str:
    text = (ROOT / "server" / "pyproject.toml").read_text(encoding="utf-8")
    return re.search(r'^version = "([^"]+)"', text, re.M).group(1)


def win_resource() -> None:
    v = version()
    nums = [int(x) for x in re.findall(r"\d+", v)[:3]] + [0]
    t = tuple(nums[:4])
    (ROOT / "packaging" / "windows" / "version_info.txt").write_text(f"""VSVersionInfo(
  ffi=FixedFileInfo(filevers={t}, prodvers={t}, mask=0x3f, flags=0x0, OS=0x40004, fileType=0x1, subtype=0x0, date=(0, 0)),
  kids=[
    StringFileInfo([StringTable('040904B0', [
      StringStruct('CompanyName', 'Pianalytics'),
      StringStruct('FileDescription', 'Pianalytics piano tutor'),
      StringStruct('FileVersion', '{v}'),
      StringStruct('InternalName', 'Pianalytics'),
      StringStruct('OriginalFilename', 'Pianalytics.exe'),
      StringStruct('ProductName', 'Pianalytics'),
      StringStruct('ProductVersion', '{v}')])]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
""", encoding="utf-8")


if __name__ == "__main__":
    if "--win-resource" in sys.argv:
        win_resource()
    else:
        print(version())

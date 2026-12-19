"""Entry point of the frozen desktop app (PyInstaller runs this file as a script)."""
import sys

from pianalytics.desktop import main

sys.exit(main())

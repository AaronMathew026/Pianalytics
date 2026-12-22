"""Pictures the person puts on things: a piece's cover, the page background, and the originals behind the profile
photo and the banner, kept so the crop can be changed later.

The browser cuts and shrinks (web/src/PictureEditor.tsx); here a picture is only checked, stored and synced. Keys are a
piece's id, or one of PERSONAL. A cover can also be drawn (``kind`` other than "picture"), and then has no image.
"""
from __future__ import annotations

import base64
import binascii
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

PERSONAL = ("avatar", "banner", "background")
ART = ("notes", "keys", "strings", "waves", "staff", "initial", "plain")
Art = Literal["notes", "keys", "strings", "waves", "staff", "initial", "plain"]
MAX_PICTURE, MAX_SOURCE = 1024 * 1024, 1800 * 1024  # together, as base64, they fit in one 4 MB sync record
COLOUR = r"^#[0-9a-f]{6}$"


class Crop(BaseModel):
    """The point of the original at the middle of the frame (0 to 1), the zoom (1 just fills it), and quarter turns."""
    model_config = ConfigDict(extra="ignore")
    x: float = Field(0.5, ge=0, le=1)
    y: float = Field(0.5, ge=0, le=1)
    zoom: float = Field(1, ge=0.05, le=8)
    turn: Literal[0, 90, 180, 270] = 0


class PictureMeta(BaseModel):
    model_config = ConfigDict(extra="ignore")
    kind: Literal["picture", "notes", "keys", "strings", "waves", "staff", "initial", "plain"] = "picture"
    colour: str | None = Field(None, pattern=COLOUR, description="Of a drawn cover; None: the hands' and accent colours.")
    crop: Crop | None = None
    dim: float = Field(0, ge=0, le=0.8, description="How much a cover picture is darkened.")
    notes: bool = Field(False, description="The piece's notes on top of the picture.")


def image_type(data: bytes) -> str | None:
    """The type from the bytes themselves: what the browser says is not trusted."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def decode(text: str | None, limit: int) -> bytes | None:
    """A picture from base64. ValueError if it is not one, or too large."""
    if not text:
        return None
    if len(text) > limit * 4 // 3 + 4:
        raise ValueError("the picture is too large")
    try:
        data = base64.b64decode(text, validate=True)
    except binascii.Error:
        raise ValueError("the picture arrived damaged") from None
    if image_type(data) is None:
        raise ValueError("a PNG, JPEG or WebP image, please")
    return data


def encode(data: bytes | None) -> str | None:
    return base64.b64encode(data).decode() if data else None

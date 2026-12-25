import io
import re
import unittest
from unittest import mock

from PIL import Image

from core.bridge import AurionBridge
from core.palette import cover_palette


def cover(*bands):
    """Portada de prueba con franjas (color, alto en %)."""
    image = Image.new("RGB", (100, 100))
    top = 0
    for color, height in bands:
        image.paste(color, (0, top, 100, top + height))
        top += height
    data = io.BytesIO()
    image.save(data, "PNG")
    return data.getvalue()


def parts(color):
    return [float(value) for value in re.fullmatch(r"oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)", color).groups()]


class CoverPaletteTests(unittest.TestCase):
    def test_a_tiny_vivid_spot_does_not_beat_the_real_colours(self):
        palette = cover_palette(cover(((20, 60, 90), 60), ((200, 170, 90), 38), ((255, 0, 0), 2)))
        self.assertTrue(70 < parts(palette["light"])[2] < 110)   # dorado
        self.assertTrue(220 < parts(palette["dark"])[2] < 260)   # azul
        self.assertGreater(parts(palette["light"])[0], parts(palette["dark"])[0])

    def test_one_family_of_colour_is_used_for_both(self):
        palette = cover_palette(cover(((180, 30, 30), 50), ((120, 20, 20), 50)))
        self.assertEqual(palette["light"], palette["dark"])

    def test_a_black_and_white_cover_stays_gray(self):
        for color in cover_palette(cover(((0, 0, 0), 50), ((255, 255, 255), 50))).values():
            self.assertLess(parts(color)[1], 0.01)

    def test_bridge_ignores_bad_addresses_and_failures(self):
        bridge = object.__new__(AurionBridge)
        self.assertIsNone(bridge.get_cover_palette("file:///c:/x.png"))
        with mock.patch("urllib.request.urlopen", side_effect=TimeoutError()):
            self.assertIsNone(bridge.get_cover_palette("https://a.test/x.png"))
        with mock.patch("urllib.request.urlopen", return_value=io.BytesIO(b"no es una imagen")):
            self.assertIsNone(bridge.get_cover_palette("https://a.test/x.png"))


if __name__ == "__main__":
    unittest.main()

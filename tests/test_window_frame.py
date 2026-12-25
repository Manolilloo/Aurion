import unittest

from core.window_frame import (
    comfortable_zoom, companion_rect, follow_mouse_resize, rect_under_cursor, resized_rect, snap_zone
)

RECT = (100, 100, 1500, 900)
MIN = (1100, 650)


class ResizedRectTests(unittest.TestCase):
    def test_each_edge_moves_only_its_side(self):
        self.assertEqual(resized_rect(RECT, "e", 50, 70, MIN), (100, 100, 1550, 900))
        self.assertEqual(resized_rect(RECT, "s", 50, 70, MIN), (100, 100, 1500, 970))
        self.assertEqual(resized_rect(RECT, "w", -50, 70, MIN), (50, 100, 1500, 900))
        self.assertEqual(resized_rect(RECT, "n", 50, -70, MIN), (100, 30, 1500, 900))

    def test_corners_move_two_sides(self):
        self.assertEqual(resized_rect(RECT, "se", 50, 70, MIN), (100, 100, 1550, 970))
        self.assertEqual(resized_rect(RECT, "nw", -50, -70, MIN), (50, 30, 1500, 900))

    def test_minimum_size_keeps_the_opposite_side_still(self):
        self.assertEqual(resized_rect(RECT, "nw", 5000, 5000, MIN), (400, 250, 1500, 900))
        self.assertEqual(resized_rect(RECT, "se", -5000, -5000, MIN), (100, 100, 1200, 750))


MONITOR = (0, 0, 2560, 1440)
WORK = (0, 0, 2560, 1392)
SMALL = (940, 650)


class SnapZoneTests(unittest.TestCase):
    def zone(self, x, y, monitor=MONITOR, work=WORK):
        return snap_zone((x, y), monitor, work, SMALL)

    def test_middle_and_bottom_leave_the_window_free(self):
        self.assertIsNone(self.zone(1200, 700))
        self.assertIsNone(self.zone(1200, 1439))

    def test_top_maximizes_and_sides_take_half(self):
        self.assertEqual(self.zone(1200, 0), "max")
        self.assertEqual(self.zone(0, 700), (0, 0, 1280, 1392))
        self.assertEqual(self.zone(2559, 700), (1280, 0, 2560, 1392))

    def test_corners_take_a_quarter_only_if_it_fits(self):
        self.assertEqual(self.zone(0, 0), (0, 0, 1280, 696))
        self.assertEqual(self.zone(2559, 1439), (1280, 696, 2560, 1392))
        full_hd = (313, -1080, 2233, 0), (313, -1080, 2233, -48)
        self.assertEqual(self.zone(313, -1080, *full_hd), (313, -1080, 1273, -48))

    def test_half_grows_to_the_minimum_on_small_screens(self):
        laptop = (0, 0, 1366, 768), (0, 0, 1366, 720)
        self.assertEqual(self.zone(1365, 300, *laptop), (426, 0, 1366, 720))

    def test_grabbed_point_stays_under_the_mouse(self):
        self.assertEqual(rect_under_cursor((1280, 10), (0, 0, 2560, 1392), (1320, 780)), (620, 0, 1940, 780))
        self.assertEqual(rect_under_cursor((0, 10), (0, 0, 2560, 1392), (1320, 780)), (0, 0, 1320, 780))


class CompanionTests(unittest.TestCase):
    def test_sits_in_the_corner_and_follows_the_screen_scale(self):
        self.assertEqual(companion_rect(WORK, 420, 600, 1), (2120, 772, 2540, 1372))
        self.assertEqual(companion_rect(WORK, 420, 600, 1.5), (1900, 462, 2530, 1362))

    def test_never_leaves_the_screen(self):
        left, top, right, bottom = companion_rect((0, 0, 800, 500), 420, 900, 1)
        self.assertEqual((top, bottom), (20, 480))


class ComfortableZoomTests(unittest.TestCase):
    def test_grows_with_the_screen_and_never_shrinks(self):
        self.assertEqual(comfortable_zoom(1366, 768), 1.0)
        self.assertEqual(comfortable_zoom(1920, 1080), 1.1)
        self.assertEqual(comfortable_zoom(2560, 1440), 1.5)
        self.assertEqual(comfortable_zoom(20000, 20000), 2.5)

    def test_the_tightest_side_decides(self):
        self.assertEqual(comfortable_zoom(3440, 1440), 1.5)


class FollowMouseTests(unittest.TestCase):
    def test_ignores_unknown_edges_and_missing_window(self):
        self.assertFalse(follow_mouse_resize(object(), "centro"))
        self.assertFalse(follow_mouse_resize(object(), "e"))


if __name__ == "__main__":
    unittest.main()

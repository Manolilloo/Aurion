import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core.pace import MAX_REST, Pace
from core.stream_links import DownloadFailure

VIDEO = "https://nika.playmudos.com/naruto/a.m3u8?st=1"


class Clock:
    def __init__(self):
        self.now = 100.0

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


class PaceTests(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.pace = Pace(self.clock, self.clock.sleep)

    def test_spaces_requests_and_never_passes_the_limit_of_the_server(self):
        moments = []
        for _ in range(40):
            self.pace.wait(VIDEO)
            moments.append(self.clock.now)
        busiest = max(sum(start <= one < start + 10 for one in moments) for start in moments)
        self.assertLess(busiest, 20)

    def test_two_requests_take_two_turns(self):
        self.pace.wait(VIDEO, 2)
        self.pace.wait(VIDEO)
        self.assertAlmostEqual(self.clock.now, 101.4)

    def test_other_servers_do_not_wait(self):
        for _ in range(50):
            self.pace.wait("https://cdn5.ducvomes.com/1.ts")
        self.pace.rest("https://voe.sx/e/abc")
        self.assertEqual(self.clock.now, 100)

    def test_a_rest_also_delays_who_already_had_a_turn(self):
        self.pace.wait(VIDEO)
        slept = []

        def sleep(seconds):
            if not slept:
                self.pace.rest(VIDEO, 12)
                self.pace.rest(VIDEO, 12)     # otro que se ha encontrado el mismo corte
            slept.append(seconds)
            self.clock.now += seconds

        self.pace._sleep = sleep
        self.pace.wait(VIDEO)
        self.assertGreaterEqual(self.clock.now, 112)
        self.assertLess(self.clock.now, 114)

    def test_a_long_rest_is_not_waited_for_unless_it_is_the_last_option(self):
        page = "https://jkanime.net/jkplayer/um?e=1"
        self.pace.rest(page, 848)
        with self.assertRaises(DownloadFailure) as caught:
            self.pace.wait(page)
        self.assertEqual(caught.exception.reason, "busy")
        self.assertEqual((self.clock.now, round(self.pace.left(page))), (100, 848))
        told = []
        self.pace.wait(page, stop=told.append, patience=MAX_REST)
        self.assertEqual((self.clock.now, round(told[0]), told[-1]), (948, 848, 0))

    def test_cancelling_leaves_the_queue(self):
        self.pace.rest(VIDEO, 12)
        with self.assertRaisesRegex(Exception, "CANCELADO"):
            self.pace.wait(VIDEO, stop=lambda _left: (_ for _ in ()).throw(Exception("CANCELADO")))


if __name__ == "__main__":
    unittest.main()

import unittest
from unittest.mock import Mock, patch

from core.bridge import AurionBridge


class TrayAndDiscordTests(unittest.TestCase):
    def setUp(self):
        self.bridge = object.__new__(AurionBridge)
        self.bridge._window, self.bridge.tray, self.bridge.presence = Mock(), Mock(), Mock()
        self.bridge._is_minimized, self.bridge._asked_about = False, set()
        self.bridge.config = {"settings": {}}
        self.bridge.save_config = Mock(side_effect=lambda data: self.bridge.config.update(data) or True)
        memory = patch("core.bridge.save_memory")
        memory.start()
        self.addCleanup(memory.stop)

    def test_minimising_hides_it_by_the_clock_and_explains_it_once(self):
        self.bridge.minimize_window()
        self.bridge.minimize_window()
        self.bridge._window.minimize.assert_not_called()
        self.bridge.tray.say.assert_called_once()

    def test_the_taskbar_is_used_if_chosen_or_if_the_icon_fails(self):
        self.bridge.config["settings"]["tray_on_minimize"] = False
        self.bridge.minimize_window()
        self.bridge.tray.hide.assert_not_called()
        self.bridge.config["settings"]["tray_on_minimize"] = True
        self.bridge.tray.hide.return_value = False
        self.bridge.minimize_window()
        self.assertEqual(self.bridge._window.minimize.call_count, 2)

    def test_closing_keeps_it_by_the_clock_unless_that_is_off_or_fails(self):
        self.bridge.close_app = Mock()
        self.bridge.leave_window()
        self.bridge.close_app.assert_not_called()
        self.assertTrue(self.bridge._is_minimized)
        self.assertIn("Salir", self.bridge.tray.say.call_args.args[1])
        self.bridge.tray.hide.return_value = False      # sin icono no habría forma de volver
        self.bridge.leave_window()
        self.bridge.tray.hide.return_value = True
        self.bridge.config["settings"]["tray_on_minimize"] = False
        self.bridge.leave_window()
        self.assertEqual(self.bridge.close_app.call_count, 2)
        self.bridge._window.minimize.assert_not_called()

    def test_coming_forward_takes_it_out_of_the_tray(self):
        with patch("core.bridge.bring_to_front") as front:
            self.assertTrue(self.bridge.bring_forward())
            front.assert_not_called()
            self.bridge.tray.show.return_value = False
            self.bridge.bring_forward()
            front.assert_called_once()

    def test_only_a_real_answer_changes_discord(self):
        for odd in (None, 1, "sí"):
            self.assertFalse(self.bridge.set_presence(odd))
        self.assertIsNone(self.bridge._discord_answer())
        self.assertTrue(self.bridge.set_presence(True))
        self.assertTrue(self.bridge._discord_answer())
        for odd in (("", 1), ("a", 0), ("a", True), ("a", "1"), (3, 1), ("a" * 401, 1)):
            self.assertFalse(self.bridge.choose_presence(*odd))
        self.bridge.presence.choose.assert_not_called()
        self.bridge.choose_presence("naruto|1", None)
        self.bridge.presence.choose.assert_called_once_with("naruto|1", None)

    def test_only_the_known_pictures_are_taken(self):
        self.assertEqual(self.bridge._discord_picture(), "both")
        self.assertFalse(self.bridge.set_presence_picture("https://otra.cosa"))
        self.assertTrue(self.bridge.set_presence_picture("scene"))
        self.assertEqual(self.bridge._discord_picture(), "scene")

    def test_a_question_is_told_from_the_tray_once(self):
        playing = {"key": "a|1", "title": "NARUTO", "status": "confirm"}
        for _ in range(2):
            self.bridge._on_presence({"answer": None, "playing": playing})
        self.bridge._on_presence({"answer": True, "playing": {**playing, "status": "ok"}})
        self.assertEqual(self.bridge.tray.say.call_count, 1)
        self.bridge._on_presence({"answer": True, "playing": playing})
        self.assertEqual(self.bridge.tray.say.call_count, 2)


if __name__ == "__main__":
    unittest.main()

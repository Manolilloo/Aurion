import io
import json
import unittest
from unittest.mock import patch

from core import spanish
from core.spanish import MAX_TEXT, Spanish, ask_mymemory, shorten

TEXT = "Naruto starts his fight with Neji in the arena."


class FakeDatabase:
    def __init__(self):
        self.saved = {}

    def get_translation(self, source):
        return self.saved.get(source)

    def save_translation(self, source, text):
        self.saved[source] = text
        return True


class SpanishTests(unittest.TestCase):
    def setUp(self):
        self.db, self.asked, self.now, self.fails = FakeDatabase(), [], 0.0, False

    def ask(self, text):
        self.asked.append(text)
        if self.fails:
            raise OSError("sin red")
        return "Naruto empieza su combate."

    def make(self):
        return Spanish(self.db, self.ask, lambda: self.now)

    def test_each_text_is_translated_only_once_ever(self):
        one = self.make()
        self.assertEqual((one.of(TEXT), one.of(TEXT)), ("Naruto empieza su combate.",) * 2)
        self.assertEqual(self.make().of(TEXT), "Naruto empieza su combate.")
        self.assertEqual(self.asked, [TEXT])

    def test_a_failure_waits_before_trying_again(self):
        one, self.fails = self.make(), True
        with patch("builtins.print"):
            self.assertEqual((one.of(TEXT), one.of(TEXT + " Again.")), ("", ""))
        self.assertEqual((len(self.asked), self.db.saved), (1, {}))
        self.fails, self.now = False, spanish.RETRY_SECONDS + 1
        self.assertTrue(one.of(TEXT))

    def test_empty_short_and_foreign_texts_are_not_sent(self):
        for text in ("", None, "TBA", "日向ネジとナルトの戦いがついに始まる、サスケはまだ来ない。"):
            self.assertEqual(self.make().of(text), "")
        self.assertEqual(self.asked, [])

    def test_long_texts_keep_whole_sentences(self):
        first = "A" * 100 + "."
        self.assertEqual(shorten(f"{first} {'B' * 100}. {'C' * 100}."), f"{first} {'B' * 100}.")
        cut = shorten("palabra " * 100)
        self.assertTrue(len(cut) <= MAX_TEXT + 1 and cut.endswith("palabra…"), cut)

    def test_a_notice_from_the_service_is_not_a_translation(self):
        def answer(**data):
            return patch.object(spanish.urllib.request, "urlopen", return_value=io.BytesIO(json.dumps(data).encode()))
        with answer(responseStatus=200, responseData={"translatedText": "Va &quot;bien&quot;"}):
            self.assertEqual(ask_mymemory(TEXT), 'Va "bien"')
        for status, text in ((429, "x"), ("200", "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS"), (200, None)):
            with answer(responseStatus=status, responseData={"translatedText": text}), self.assertRaises(ValueError):
                ask_mymemory(TEXT)


if __name__ == "__main__":
    unittest.main()

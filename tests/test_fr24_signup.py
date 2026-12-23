"""Answers to the questions of the feeder program of Flightradar24."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "plugins", "helpers"))
import fr24_signup as fr24  # noqa: E402


class SignUp(unittest.TestCase):
    def test_answers_to_the_last_question(self):
        rules = fr24.answers("a@example.org", 51.23456, 7.98765, "127.0.0.1", "30005")
        self.assertEqual(fr24.reply("Step 1.1 - Enter your email address (username@domain.tld)\n$:", rules), "a@example.org")
        self.assertEqual(fr24.reply("email address (username@domain.tld) ok\nStep 3.A - Enter antenna's latitude", rules), "51.23")
        self.assertEqual(fr24.reply(" 1 - DVBT Stick (USB)\n 4 - ModeS Beast (USB/Network)\nEnter your receiver type (1-6)$:", rules), "4")
        self.assertIsNone(fr24.reply("Welcome", rules))

    def test_result(self):
        self.assertEqual(fr24.result("+ Your sharing key (0123456789abcdef) has been\n+ Your radar id is T-TEST1, please"), {"key": "0123456789abcdef", "radar": "T-TEST1"})
        self.assertIn("Invalid", fr24.result("x\nInvalid email provided\n")["error"])


if __name__ == "__main__":
    unittest.main()

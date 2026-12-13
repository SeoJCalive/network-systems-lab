import os
import re
import subprocess
import sys
import unittest

from nw_sim.language import CATALOGS, FORMATS, localize


class LanguageTests(unittest.TestCase):
    def command(self, lang, *args):
        env = os.environ.copy()
        env.pop('NSL_LANG', None)
        if lang:
            env['NSL_LANG'] = lang
        return subprocess.run([sys.executable, 'main.py', *args], env=env, capture_output=True, text=True)

    def test_cli_help_defaults_to_english_and_can_show_korean(self):
        en = self.command(None, '--help')
        ko = self.command('ko', '--help')
        self.assertEqual((en.returncode, ko.returncode), (0, 0))
        self.assertIn('usage:', en.stdout)
        self.assertIn('Shared bottleneck', en.stdout)
        self.assertNotIn('병목', en.stdout)
        self.assertIn('사용법:', ko.stdout)
        self.assertIn('병목 나눠 쓰기', ko.stdout)
        self.assertIn('--example {bottleneck,dual,line,triangle}', ko.stdout)

    def test_cli_validation_follows_language_without_changing_exit_status(self):
        for lang, expected in [(None, 'invalid choice'), ('ko', '잘못된 값')]:
            result = self.command(lang, '--example', 'unknown')
            self.assertEqual(result.returncode, 2)
            self.assertIn(expected, result.stderr)
            self.assertIn('unknown', result.stderr)

    def test_legacy_diagnostic_translation_preserves_unknown_text(self):
        self.assertEqual(localize('경로를 확인하세요.', 'en'), 'Check the route.')
        self.assertEqual(localize('Check the route.', 'ko'), '경로를 확인하세요.')
        self.assertEqual(localize('사용자 메모', 'en'), '사용자 메모')

    def test_registered_translations_are_complete(self):
        english = CATALOGS['en']
        self.assertEqual(FORMATS.keys(), english['formats'].keys())
        fields = re.compile(r'\{\w+\}|%(?:\(\w+\))?[rs]')
        for lang, catalog in CATALOGS.items():
            self.assertEqual(catalog.keys(), english.keys(), lang)
            for section, entries in english.items():
                translated = catalog[section]
                self.assertEqual(entries.keys(), translated.keys(), (lang, section))
                for key, source in entries.items():
                    with self.subTest(lang=lang, section=section, key=key):
                        self.assertTrue(translated[key].strip())
                        self.assertCountEqual(fields.findall(source), fields.findall(translated[key]))

    def test_missing_translation_retains_english_and_format_arguments(self):
        from unittest.mock import patch
        with patch.dict(CATALOGS['ko']['engine'], clear=True), patch.dict(CATALOGS['ko']['formats'], clear=True):
            self.assertEqual(localize('No route', 'ko'), 'No route')
            self.assertEqual(localize('Duplicate link A:B', 'ko'), 'Duplicate link A:B')

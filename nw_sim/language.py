"""Translate at display boundaries, leaving stored English diagnostics and codes stable."""
import json
import os
from pathlib import Path
import re


STATIC = Path(__file__).resolve().parents[1] / 'web_ui' / 'static'
LANGUAGES = json.loads((STATIC / 'languages.json').read_text(encoding='utf-8'))
CATALOGS = {code: json.loads((STATIC / f'{code}.json').read_text(encoding='utf-8')) for code in LANGUAGES}
# Legacy traces may contain rendered diagnostics rather than the English originals.
ORIGINAL = {text: key for data in CATALOGS.values() for key, text in data['engine'].items()}
FORMATS = {
    'file_size': re.compile(r"Select a file no larger than (\d+) MB\."),
    'fields': re.compile(r"Expected fields: (.+)"),
    'integer': re.compile(r"(.+): expected integer (-?\d+)\.\.(-?\d+)"),
    'items': re.compile(r"(.+): expected (\d+)\.\.(\d+) items"),
    'duplicate_link': re.compile(r"Duplicate link (.+)"),
    'unexpected_exit': re.compile(r"(.+) exited unexpectedly: (-?\d+)"),
    'invalid_int': re.compile(r"invalid literal for int\(\) with base 10: (.+)"),
    'missing_values': re.compile(r"not enough values to unpack.*"),
}


def language(value=None):
    code = os.environ.get('NSL_LANG') if value is None else value
    return code if code in LANGUAGES else 'en'


def localize(text, lang):
    catalog = CATALOGS.get(lang, CATALOGS['en'])
    key = text if text in CATALOGS['en']['engine'] else ORIGINAL.get(text)
    if key is not None:
        return catalog['engine'].get(key) or key
    if lang != 'en':
        for name, pattern in FORMATS.items():
            if match := pattern.fullmatch(text):
                template = catalog['formats'].get(name)
                return template.format(*match.groups()) if template else text
    return text


def cli_parser(lang, **options):
    import argparse

    # argparse uses gettext for its built-in headings and diagnostics.
    if lang != 'en':
        argparse._ = lambda text: localize(text, lang)
    return argparse.ArgumentParser(**options)


# Route evidence is regenerated from stored offers/paths. Also cover old rows
# that stored these display strings rather than the underlying evidence.
EVIDENCE_TERMS = ('Not received', 'No route', 'Loop excluded', ' selected',
                  'Unavailable', 'Bypasses node', 'Active', 'Standby', 'Backup', 'Primary', 'None')


def evidence(lang):
    return {data['engine'].get(key, key): localize(key, lang)
            for data in CATALOGS.values() for key in EVIDENCE_TERMS}

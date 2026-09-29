import unittest
from nw_sim.scenario import PRESETS, load, profiles, validate


class ScenarioTests(unittest.TestCase):
    def test_presets(self):
        for name in ('dual', 'line', 'ring', 'mesh'):
            s = load(PRESETS / f'{name}.json')
            self.assertIn(s['source'], profiles(s, s['links'][0]['b'], []))

    def test_invalid_input(self):
        s = load(PRESETS / 'dual.json')
        for changes in [dict(version=True), dict(interval=0), dict(nodes=s['nodes'] * 2),
                        dict(source=[]), dict(port=999), dict(sink='Host'),
                        dict(links=[dict(a='Host', b='Host', ms=2)]),
                        dict(links=s['links'] + [dict(a='Agent', b='Host', ms=80)])]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                validate(s | changes)
        for f in [dict(target='R2:R1'), dict(type='disconnect'), dict(at=-1), dict(duration=30001),
                  dict(ackOnly=1), dict(value=101), dict(value=0), dict(extra=True),
                  dict(target='Host'), dict(value=3.4)]:
            with self.subTest(f=f), self.assertRaises(ValueError):
                validate(s | dict(faults=[s['faults'][0] | f]))
        for target in [['Host'] * 2, [], ['X'], None, [n['id'] for n in s['nodes']]]:
            with self.assertRaises(ValueError):
                validate(s | dict(faults=[dict(type='partition', target=target, at=1, duration=2)]))

    def test_overlapping_faults_are_composed_per_direction(self):
        s = load(PRESETS / 'line.json')
        fs = [dict(type=k, target='R1:R2', value=v) for k, v in
              [('latency', 1), ('latency', 3), ('congestion', 100), ('loss', 25)]]
        p = profiles(s, 'R1', fs + [s['faults'][0]])
        self.assertEqual(p['R2'], dict(cut=False, ms=124, service=100, loss=25, ack=100))
        self.assertEqual(p['Host']['ack'], 0)

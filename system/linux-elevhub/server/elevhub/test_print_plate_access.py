import ipaddress
import json
from pathlib import Path
import ssl
import tempfile
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from print_plates import allowed_peer, handle, plate_request
from makerspace_store import Conflict


class PlateAccessTests(unittest.TestCase):
    network = ipaddress.ip_network('192.0.2.0/24')

    def test_only_configured_network(self):
        self.assertTrue(allowed_peer('192.0.2.47', self.network))
        for address in ('198.51.100.2', '127.0.0.1'):
            self.assertFalse(allowed_peer(address, self.network))
        self.assertFalse(allowed_peer('192.0.2.47', None))

    def test_only_plate_fields_reach_client(self):
        printers = Mock()
        plate = dict(id='p1', name='Printer 1', status='waiting', token=uuid4().hex)
        printers.plates.return_value = {'plates': [dict(plate, host='private')], 'jobs': ['private']}
        self.assertEqual(plate_request(printers, None), {'plates': [plate]})

    def test_known_states_without_a_token_are_preserved(self):
        printers = Mock()
        states = ('clear', 'blocked', 'offline', 'printing', 'preparing', 'starting')
        rows = [dict(id=f'p{i}', name=f'Printer {i}', status=state, token='')
                for i, state in enumerate(states)]
        printers.plates.return_value = {'plates': rows}
        self.assertEqual(plate_request(printers, None), {'plates': rows})

    def test_bad_rows_cannot_hide_working_printers_or_grant_a_confirmation(self):
        printers = Mock()
        plate = dict(id='p1', name='Printer 1', status='waiting', token=uuid4().hex)
        other = dict(plate, id='p2', name='Printer 2', token=uuid4().hex)
        unknown = dict(other, status='unknown', token='')
        for bad_rows, expected in (
                ([None, {}], []),
                ([dict(other, id='../p2')], []),
                ([dict(other, name={'private': 'private'})], []),
                ([dict(other, status='new-state')], [unknown]),
                ([dict(other, status={'private': 'private'})], [unknown]),
                ([dict(other, token='fixture-invalid')], [unknown]),
                ([dict(other, status='clear')], [unknown]),
                ([other, dict(other, token=uuid4().hex)], [unknown]),
                ([other, {'id': other['id']}], [unknown]),
                ([{'id': other['id']}, other], [unknown])):
            with self.subTest(rows=bad_rows):
                printers.plates.return_value = {'plates': [*bad_rows, plate]}
                self.assertEqual(plate_request(printers, None), {'plates': [*expected, plate]})

    def test_empty_list_is_distinct_from_unusable_plate_data(self):
        printers = Mock()
        printers.plates.return_value = {'plates': []}
        self.assertEqual(plate_request(printers, None), {'plates': []})
        for rows in ({}, '', None, [None, {}]):
            with self.subTest(rows=rows), self.assertRaises(OSError):
                printers.plates.return_value = {'plates': rows}
                plate_request(printers, None)

    def test_confirmation_errors_are_not_retried_or_exposed(self):
        request = {'id': 'p1', 'token': uuid4().hex}
        for reply, status in ((Conflict('private'), 409), (ValueError('private'), 400),
                              (TimeoutError('private'), 503), (PermissionError('private'), 503),
                              ({}, 503), ({'ok': 1}, 503), ({'ok': False}, 503)):
            with self.subTest(reply=reply), patch('print_plates.plate_network', return_value=self.network):
                handler = Mock()
                handler.connection.__class__ = ssl.SSLSocket
                handler.client_address = ('192.0.2.47', 12345)
                handler.headers = {'Host': 'test.invalid', 'Origin': 'https://test.invalid'}
                send = handler.server.makerspace.printers.plates
                if isinstance(reply, Exception):
                    send.side_effect = reply
                else:
                    send.return_value = reply
                self.assertTrue(handle(handler, '/api/printplader', request))
                send.assert_called_once_with(request)
                handler.svar.assert_called_once()
                code, payload = handler.svar.call_args.args
                self.assertEqual(code, status)
                self.assertEqual(set(payload), {'error'})
                self.assertNotIn('private', payload['error'])

    def test_only_current_plate_can_be_requested(self):
        printers = Mock()
        printers.plates.return_value = {'ok': True}
        request = {'id': 'p1', 'token': uuid4().hex}
        self.assertEqual(plate_request(printers, request), {'ok': True})
        printers.plates.assert_called_once_with(request)
        with self.assertRaises(ValueError):
            plate_request(printers, dict(request, action='other'))

    def test_station_never_publishes_legacy_teacher_addresses(self):
        with tempfile.TemporaryDirectory() as folder:
            handler = Mock()
            handler.connection.__class__ = ssl.SSLSocket
            handler.client_address = ('192.0.2.47', 12345)
            handler.server.tilstand.mappe = Path(folder)
            handler.server.makerspace.printers.plates.return_value = {'plates': []}
            config = Path(folder) / 'pladenet.json'
            urls = ('https://print.example.test:8781/laerer', 'http://print.example.test/laerer',
                    'https://name:password@print.example.test/laerer', 'javascript:alert(1)',
                    'https://print.example.test:99999/laerer', '/laerer')
            for url in urls:
                with self.subTest(url=url):
                    config.write_text(json.dumps({'cidr': str(self.network), 'laererside': url}), encoding='utf-8')
                    self.assertTrue(handle(handler, '/api/printplader'))
                    expected = {'plates': []}
                    handler.svar.assert_called_with(200, expected)

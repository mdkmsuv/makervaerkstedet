"""Regression coverage for explicitly approved public illustrations and videos."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from scripts import public_source
from tests.test_public_source_export import _tree

GUIDE_ASSETS = 'apps/3dprint/web/assets/model3d/guide-demo/'
GUIDE_STEPS = {'bue-skilt': 2, 'drej-skaal': 2, 'frihaand-h': 2, 'navneskilt': 11, 'terning': 6, 'snemand': 8, 'spillebrik': 7}


class PublicSourceAssetTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = public_source._repo_root()
        cls.policy = public_source._load_policy(cls.root)
        cls.items = cls.policy["publicImages"]
        cls.by_path = {item["path"]: item for item in cls.items}

    def test_schema_pins_existing_non_logo_runtime_assets(self):
        self.assertEqual(len(self.items), 73, 'New public assets require an explicit allowlist review')
        required = {'system/linux-elevhub/server/elevhub/web/assets/workshop-' + name for name in (
            'folie-v2.webp', 'laser-v2.webp', '3d-v2.webp', 'scratch-v2.png',
            'microbit-v2.png', 'internet-v2.png')}
        required.update('apps/3dprint/web/assets/model3d/' + name for name in (
            'form-thumbnails.png', 'print-move-in.png', 'print-move-in-still.png',
            'print-shrink.png', 'print-shrink-still.png'))
        required.update(f'{GUIDE_ASSETS}{guide}/{step}-still.png'
                        for guide, size in GUIDE_STEPS.items() for step in range(1, size + 1))
        required.update(f'{GUIDE_ASSETS}print/{step}-still.png' for step in (1, 2))
        self.assertTrue(required <= set(self.by_path), required - set(self.by_path))
        self.assertEqual(len(self.by_path), len(self.items))
        explicit = set(self.policy["explicitFiles"])
        self.assertTrue(set(self.by_path).issubset(explicit))
        self.assertFalse(any("logo" in path.lower() for path in self.by_path))
        self.assertFalse(any("output" in Path(path).parts for path in self.by_path))
        for item in self.items:
            path = self.root / item["path"]
            self.assertTrue(path.is_file(), item["path"])
            self.assertRegex(item["sha256"], r"^[0-9a-f]{64}$")
            self.assertTrue(item["provenance"].strip(), item["path"])
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), item["sha256"], item["path"])

    def test_policy_audit_selects_every_pinned_image(self):
        audited = public_source.audit(self.root, self.policy)
        self.assertGreater(audited["files"], len(self.items))
        collected = {item.relative: item for item in public_source._collect(self.root, self.policy)}
        self.assertTrue(set(self.by_path).issubset(collected))
        for path, expected in self.by_path.items():
            self.assertEqual(collected[path].sha256, expected["sha256"], path)

    def test_workshop_fonts_and_third_party_notices_follow_the_apps(self):
        explicit = set(self.policy['explicitFiles'])
        pins = public_source._public_font_map(self.policy)
        for app_id in ('folie', 'laser'):
            folder = self.root / 'apps' / app_id / 'web/assets/workshop-fonts'
            fonts = sorted(folder.glob('*.ttf'))
            self.assertEqual(len(fonts), 11)
            for font in fonts:
                name = font.relative_to(self.root).as_posix()
                self.assertEqual(pins[name], hashlib.sha256(font.read_bytes()).hexdigest())
            notices = sorted(folder.glob('*.txt'))
            self.assertEqual(len(notices), len(fonts))
            for notice in notices:
                self.assertIn(notice.relative_to(self.root).as_posix(), explicit)
        for name in ('apps/laser/web/laservaerksted/CLIPPER-LICENSE.txt',
                     'apps/3dprint/web/assets/licenses/model3d/fflate-LICENSE.txt',
                     'apps/tegnprint/web/assets/licenses/clipper-LICENSE.txt',
                     'apps/tegnprint/web/assets/licenses/three-LICENSE.txt'):
            self.assertIn(name, explicit)
            self.assertTrue((self.root / name).is_file())

    def test_only_the_exact_3d_guide_videos_are_approved(self):
        expected = {f'{GUIDE_ASSETS}{guide}/{step}.webm'
                    for guide, size in GUIDE_STEPS.items() for step in range(1, size + 1)}
        expected.update(f'{GUIDE_ASSETS}print/{step}.webm' for step in (1, 2))
        videos = public_source._public_video_map(self.policy)
        self.assertEqual(set(videos), expected)
        collected = {item.relative: item for item in public_source._collect(self.root, self.policy)}
        self.assertTrue(expected.issubset(collected))
        for path, digest in videos.items():
            self.assertEqual(collected[path].sha256, digest, path)

    def test_unreviewed_or_disguised_videos_do_not_enter_the_public_source(self):
        item = self.policy['publicVideos'][0]
        original = (self.root / item['path']).read_bytes()
        with tempfile.TemporaryDirectory() as tmp:
            parent = Path(tmp)
            root, policy = _tree(parent)
            candidate = root / item['path']
            candidate.parent.mkdir(parents=True)
            candidate.write_bytes(original)
            policy['explicitFiles'].append(item['path'])
            with self.assertRaisesRegex(public_source.ExportError, 'publicVideos'):
                public_source.audit(root, policy)
            policy['publicVideos'] = [item]
            result = public_source.export_source(root, policy, str(parent / 'good'))
            self.assertEqual((Path(result['output']) / item['path']).read_bytes(), original)
            candidate.write_bytes(original + b'changed')
            with self.assertRaisesRegex(public_source.ExportError, 'publicVideos'):
                public_source.audit(root, policy)
            candidate.write_bytes(b'Not a video')
            policy['publicVideos'] = [dict(item, sha256=hashlib.sha256(candidate.read_bytes()).hexdigest())]
            with self.assertRaisesRegex(public_source.ExportError, 'WebM-format'):
                public_source.audit(root, policy)
            outside = 'system/web/assets/arbitrary.webm'
            policy['explicitFiles'].append(outside)
            policy['publicVideos'] = [dict(item, path=outside)]
            with self.assertRaisesRegex(public_source.ExportError, 'publicVideos'):
                public_source.audit(root, policy)

    def test_hash_pin_rejects_changed_image_before_export(self):
        item = self.items[0]
        original = (self.root / item["path"]).read_bytes()
        with tempfile.TemporaryDirectory() as tmp:
            parent = Path(tmp)
            root, policy = _tree(parent)
            relative = 'system/web/assets/' + Path(item['path']).name
            candidate = root / relative
            candidate.parent.mkdir(parents=True)
            candidate.write_bytes(original)
            policy['explicitFiles'].append(relative)
            policy['publicImages'] = [dict(item, path=relative)]
            good = public_source.export_source(root, policy, str(parent / 'good'))
            self.assertEqual((Path(good['output']) / relative).read_bytes(), original)
            candidate.write_bytes(original + b'changed')
            output = parent / 'changed'
            with self.assertRaisesRegex(public_source.ExportError, 'publicImages'):
                public_source.export_source(root, policy, str(output))
            self.assertFalse(output.exists())

    def test_unknown_images_and_relabelled_non_images_are_rejected(self):
        item = self.items[0]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / Path(item['path']).name
            path.write_bytes((self.root / item['path']).read_bytes())
            with self.assertRaisesRegex(public_source.ExportError, 'publicImages'):
                public_source._read_source(path, 64 * 1024 * 1024)
            path.write_bytes(b'not an image')
            pin = hashlib.sha256(path.read_bytes()).hexdigest()
            with self.assertRaisesRegex(public_source.ExportError, 'format'):
                public_source._read_source(path, 1024, pin)

    def test_school_logo_cannot_be_added_as_a_public_illustration(self):
        item = dict(self.items[0], path='system/web/assets/klostermarksskolen-logo.png')
        policy = dict(self.policy, explicitFiles=self.policy['explicitFiles'] + [item['path']], publicImages=[item])
        with self.assertRaisesRegex(public_source.ExportError, 'skolelogo'):
            public_source._public_image_map(policy)

    def test_runtime_reference_set_is_allowlisted(self):
        expected = {
            'system/web/assets/maker-hero-v1.webp',
            'system/web/assets/maker-game-piece-v1.webp',
            'system/web/assets/maker-pencil-pot-v1.webp',
            'system/web/assets/maker-rover-v1.webp',
            'system/web/assets/workshop-laser-v1.webp',
            'apps/folie/web/assets/workshop-vinyl-v1.webp',
            'system/web/assets/workshop-3d-bauhaus-v1.png',
            'system/linux-elevhub/server/elevhub/web/assets/hub-bauhaus-v1.png',
            'system/linux-elevhub/server/elevhub/web/assets/workshop-3d-card.png',
        }
        self.assertTrue(expected.issubset(self.by_path))

    def test_windows_pupil_client_is_outside_supported_source_manifest(self):
        manifest_text = (self.root / "deployment/public-source-manifest.json").read_text(encoding="utf-8")
        self.assertNotIn('system/windows-elevhub/client', manifest_text)
        self.assertFalse(any(item["path"].startswith('system/windows-elevhub/client/') for item in self.items))

    def test_license_and_provenance_document_are_exported(self):
        license_path = self.root / 'system/web/assets/CC-BY-4.0.txt'
        document = self.root / 'system/web/assets/PUBLIC-ILLUSTRATIONS.md'
        self.assertTrue(license_path.is_file())
        self.assertIn("Attribution 4.0 International", license_path.read_text(encoding="utf-8"))
        text = document.read_text(encoding="utf-8")
        self.assertIn("Klostermarksskolen", text)
        self.assertIn("filspecifikke prompt og genereringsdato er ikke bevaret", text)
        self.assertTrue({'system/web/assets/PUBLIC-ILLUSTRATIONS.md', 'system/web/assets/CC-BY-4.0.txt'}.issubset(
            {item.relative for item in public_source._collect(self.root, self.policy)}
        ))


if __name__ == "__main__":
    unittest.main()

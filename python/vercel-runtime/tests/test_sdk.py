from __future__ import annotations

import types
import unittest
from unittest import mock

from vercel_runtime import _sdk


class TestCachedSdkImports(unittest.TestCase):
    def setUp(self) -> None:
        _sdk._import_unless_absent.cache_clear()

    def tearDown(self) -> None:
        _sdk._import_unless_absent.cache_clear()

    def test_reuses_successful_imports(self) -> None:
        module = types.ModuleType("vercel.headers")
        with mock.patch("importlib.import_module", return_value=module) as load:
            self.assertIs(_sdk.import_cached_module("vercel.headers"), module)
            self.assertIs(_sdk.import_cached_module("vercel.headers"), module)
        load.assert_called_once_with("vercel.headers")

    def test_remembers_missing_sdk_modules(self) -> None:
        for missing in ("vercel", "vercel.cache", "vercel.cache.context"):
            with self.subTest(missing=missing):
                _sdk._import_unless_absent.cache_clear()
                error = ModuleNotFoundError(name=missing)
                with mock.patch(
                    "importlib.import_module", side_effect=error
                ) as load:
                    for _ in range(2):
                        self.assertIsNone(
                            _sdk.import_cached_module("vercel.cache.context")
                        )
                load.assert_called_once()

    def test_retries_a_broken_dependency(self) -> None:
        module = types.ModuleType("vercel.headers")
        for error in (
            ModuleNotFoundError(name="httpx"),
            ModuleNotFoundError(),
            ImportError("broken"),
        ):
            with self.subTest(error=error):
                _sdk._import_unless_absent.cache_clear()
                with mock.patch(
                    "importlib.import_module", side_effect=[error, module]
                ) as load:
                    self.assertIsNone(
                        _sdk.import_cached_module("vercel.headers")
                    )
                    self.assertIs(
                        _sdk.import_cached_module("vercel.headers"), module
                    )
                self.assertEqual(load.call_count, 2)

from __future__ import annotations

import subprocess
import sys
import textwrap
import unittest


def _run_python(source: str) -> str:
    result = subprocess.run(
        [sys.executable, "-c", textwrap.dedent(source)],
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout.strip()


class TestLazyImports(unittest.TestCase):
    def test_import_does_not_import_trio_or_sniffio(self) -> None:
        output = _run_python("""
            import sys

            from vercel_runtime import allio, crons, wait_until

            print(sorted({"sniffio", "trio"} & set(sys.modules)))
        """)
        self.assertEqual(output, "[]")

    def test_finds_trio_made_importable_after_import(self) -> None:
        # The runtime may add the application's dependencies to `sys.path`
        # only after it has imported `allio`.
        output = _run_python("""
            import sys

            class Hide:
                def find_spec(self, name, path=None, target=None):
                    if name.partition(".")[0] in {"sniffio", "trio"}:
                        raise ImportError(name)
                    return None

            hide = Hide()
            sys.meta_path.insert(0, hide)
            from vercel_runtime import allio
            sys.meta_path.remove(hide)

            async def main():
                return allio.current_async_library()

            print(allio.run(main, backend="trio"))
        """)
        self.assertEqual(output, "trio")

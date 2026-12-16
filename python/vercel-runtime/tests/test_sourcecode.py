import ast
import importlib.util
import os
import subprocess
import sys
import unittest

from tests._dist import PROJECT_ROOT


class TestLint(unittest.TestCase):
    def test_runtime_does_not_import_asyncio_directly(self) -> None:
        source_root = PROJECT_ROOT / "src" / "vercel_runtime"
        # The trio guest bridges into the asyncio server.
        allowed_importers = {
            source_root / "allio.py",
            source_root / "trio_guest.py",
        }
        direct_imports: list[str] = []

        for source_path in source_root.rglob("*.py"):
            if (
                "_vendor" in source_path.parts
                or source_path in allowed_importers
            ):
                continue

            tree = ast.parse(source_path.read_text())
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    imports_asyncio = any(
                        alias.name.partition(".")[0] == "asyncio"
                        for alias in node.names
                    )
                elif isinstance(node, ast.ImportFrom):
                    imports_asyncio = (node.module or "").partition(".")[
                        0
                    ] == "asyncio"
                else:
                    continue

                if imports_asyncio:
                    relative_path = source_path.relative_to(PROJECT_ROOT)
                    direct_imports.append(f"{relative_path}:{node.lineno}")

        self.assertEqual(direct_imports, [])

    def test_cqa_ruff_lint_check(self) -> None:
        if not importlib.util.find_spec("ruff"):
            raise unittest.SkipTest("ruff is not installed") from None

        try:
            subprocess.run(
                [sys.executable, "-m", "ruff", "check"],
                check=True,
                capture_output=True,
                cwd=PROJECT_ROOT,
            )
        except subprocess.CalledProcessError as ex:
            output = ex.output.decode()
            raise AssertionError(f"ruff validation failed:\n{output}") from None

    def test_cqa_ruff_format_check(self) -> None:
        if not importlib.util.find_spec("ruff"):
            raise unittest.SkipTest("ruff is not installed")

        try:
            subprocess.run(
                [sys.executable, "-m", "ruff", "format", "--check", "."],
                check=True,
                capture_output=True,
                cwd=PROJECT_ROOT,
            )
        except subprocess.CalledProcessError as ex:
            output = ex.output.decode()
            raise AssertionError(
                f"ruff format validation failed:\n{output}"
            ) from None

    def test_cqa_typecheck_mypy(self) -> None:
        config_path = PROJECT_ROOT / "pyproject.toml"
        if not os.path.exists(config_path):
            raise RuntimeError("could not locate pyproject.toml file")

        if not importlib.util.find_spec("mypy"):
            raise unittest.SkipTest("mypy is not installed") from None

        try:
            subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "mypy",
                    "--config-file",
                    config_path,
                ],
                check=True,
                capture_output=True,
                cwd=PROJECT_ROOT,
            )
        except subprocess.CalledProcessError as ex:
            output = ex.stdout.decode()
            if ex.stderr:
                output += "\n\n" + ex.stderr.decode()
            raise AssertionError(f"mypy validation failed:\n{output}") from None

    def test_cqa_typecheck_pyright(self) -> None:
        config_path = PROJECT_ROOT / "pyproject.toml"
        if not os.path.exists(config_path):
            raise RuntimeError("could not locate pyproject.toml file")

        if not importlib.util.find_spec("basedpyright"):
            raise unittest.SkipTest("basedpyright is not installed") from None

        try:
            subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "basedpyright",
                ],
                check=True,
                capture_output=True,
                cwd=PROJECT_ROOT,
                env=os.environ
                | {
                    # Suppress pyright-python's complaints about new
                    # pyright versions being available.
                    "PYRIGHT_PYTHON_IGNORE_WARNINGS": "1",
                },
            )
        except subprocess.CalledProcessError as ex:
            output = ex.stdout.decode()
            if ex.stderr:
                output += "\n\n" + ex.stderr.decode()
            raise AssertionError(
                f"pyright validation failed:\n{output}"
            ) from None


if __name__ == "__main__":
    unittest.main(verbosity=2)

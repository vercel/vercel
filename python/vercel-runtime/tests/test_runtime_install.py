from __future__ import annotations

import os
import tempfile
import unittest

from vercel_runtime import runtime_install


class TestResetDirectories(unittest.TestCase):
    def setUp(self) -> None:
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.deps_dir = os.path.join(root.name, "_vc_deps")
        self.scratch_dir = os.path.join(root.name, "_vc_uv_tmp")

    def test_creates_the_directories_on_a_new_instance(self) -> None:
        runtime_install.reset_directories(self.deps_dir, self.scratch_dir)

        self.assertEqual(os.listdir(self.deps_dir), [])
        self.assertEqual(os.listdir(self.scratch_dir), [])

    def test_removes_what_a_killed_install_left_behind(self) -> None:
        dist_info = os.path.join(
            self.deps_dir,
            "lib",
            "python3.12",
            "site-packages",
            "pandas-3.1.1.dist-info",
        )
        uv_cache = os.path.join(self.scratch_dir, ".tmpFjB3Ez", "archive-v0")
        for directory in (dist_info, uv_cache):
            os.makedirs(directory)
            with open(os.path.join(directory, "METADATA"), "w") as file:
                file.write("Name: pandas")

        runtime_install.reset_directories(self.deps_dir, self.scratch_dir)

        self.assertEqual(os.listdir(self.deps_dir), [])
        self.assertEqual(os.listdir(self.scratch_dir), [])


class TestSyncEnvironment(unittest.TestCase):
    def test_keeps_the_files_uv_writes_inside_the_two_directories(
        self,
    ) -> None:
        environment = runtime_install.sync_environment(
            "/tmp/_vc_deps", "/tmp/_vc_uv_tmp"
        )

        self.assertEqual(environment["VIRTUAL_ENV"], "/tmp/_vc_deps")
        self.assertEqual(environment["TMPDIR"], "/tmp/_vc_uv_tmp")


class TestSyncCommand(unittest.TestCase):
    def _options(self, command: list[str], flag: str) -> list[str]:
        return [
            command[i + 1] for i, arg in enumerate(command[:-1]) if arg == flag
        ]

    def test_skips_packages_already_in_the_bundle(self) -> None:
        command = runtime_install.sync_command(
            "/var/task/_uv/uv",
            {"projectDir": "_uv", "bundledPackages": ["shared", "web"]},
        )

        self.assertEqual(command[:2], ["/var/task/_uv/uv", "sync"])
        self.assertEqual(
            self._options(command, "--no-install-package"), ["shared", "web"]
        )

    def test_installs_a_workspace_members_own_dependencies(self) -> None:
        command = runtime_install.sync_command(
            "/var/task/_uv/uv",
            {
                "projectDir": "_uv",
                "bundledPackages": [],
                "workspacePackage": "api",
            },
        )

        self.assertEqual(self._options(command, "--package"), ["api"])

    def test_installs_the_project_when_it_is_not_a_workspace_member(
        self,
    ) -> None:
        command = runtime_install.sync_command(
            "/var/task/_uv/uv", {"projectDir": ".", "bundledPackages": []}
        )

        self.assertNotIn("--package", command)


if __name__ == "__main__":
    unittest.main()

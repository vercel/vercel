from __future__ import annotations

import asyncio
import contextlib
import sys
import types
import unittest
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, cast
from unittest.mock import patch

import sniffio
import trio

import vercel_runtime.schedules as vrs
from vercel_runtime import trio_guest

if TYPE_CHECKING:
    from collections.abc import Collection, Iterator, Mapping

DISPATCH_HEADERS: dict[str, str] = {
    "ce-type": "com.vercel.schedule.v1beta",
    "ce-vssschedulename": "jobs.reindex",
    "x-vercel-oidc-token": "firing-token",
}


class ParseError(ValueError):
    pass


@dataclass(frozen=True)
class Metadata:
    name: str


@dataclass
class Handler:
    name: str
    error: Exception | None = None
    runs: list[Metadata] = field(default_factory=list)

    async def run(self, metadata: Metadata) -> None:
        await asyncio.sleep(0)
        self.runs.append(metadata)
        if self.error is not None:
            raise self.error


@dataclass
class TrioHandler:
    name: str
    libraries: list[str] = field(default_factory=list)

    async def run(self, metadata: Metadata) -> None:
        await trio.sleep(0)
        self.libraries.append(sniffio.current_async_library())


def from_headers(headers: Mapping[str, str]) -> Metadata:
    if headers.get("ce-type") != "com.vercel.schedule.v1beta":
        raise ParseError("not a schedule dispatch")
    return Metadata(name=headers["ce-vssschedulename"])


class TestScheduleServiceApp(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.reindex = Handler("reindex")
        self.context_headers: list[dict[str, str]] = []

    def make_app(
        self,
        *handlers: Handler | TrioHandler,
        unregistered: Collection[str] = (),
    ) -> vrs._ScheduleServiceApp:
        @contextlib.contextmanager
        def headers_context(headers: Mapping[str, str]) -> Iterator[None]:
            self.context_headers.append(dict(headers))
            yield

        return vrs._ScheduleServiceApp(
            handlers={
                f"jobs.{handler.name}": handler
                for handler in handlers or (self.reindex,)
            },
            unregistered=unregistered,
            from_headers=from_headers,
            headers_context=headers_context,
            bad_request_exceptions=(ParseError,),
        )

    async def call(
        self,
        app: vrs._ScheduleServiceApp | trio_guest.TrioGuestASGI,
        *,
        method: str = "POST",
        headers: dict[str, str] | None = None,
    ) -> list[dict[str, Any]]:
        sent: list[dict[str, Any]] = []

        async def receive() -> dict[str, Any]:
            await asyncio.sleep(0)
            return {"type": "http.request", "body": b""}

        async def send(message: dict[str, Any]) -> None:
            await asyncio.sleep(0)
            sent.append(message)

        await app(
            {
                "type": "http",
                "method": method,
                "headers": [
                    (name.encode(), value.encode())
                    for name, value in (headers or DISPATCH_HEADERS).items()
                ],
            },
            receive,
            send,
        )
        return sent

    async def test_runs_the_handler_named_by_the_firing(self) -> None:
        cleanup = Handler("cleanup")
        sent = await self.call(self.make_app(self.reindex, cleanup))

        self.assertEqual(sent[0]["status"], 200)
        self.assertEqual(self.reindex.runs, [Metadata("jobs.reindex")])
        self.assertEqual(cleanup.runs, [])
        self.assertEqual(self.context_headers, [DISPATCH_HEADERS])

    async def test_runs_trio_handlers_under_the_trio_guest(self) -> None:
        handler = TrioHandler("reindex")
        app = trio_guest.TrioGuestASGI(self.make_app(handler))
        sent = await self.call(app)

        self.assertEqual(sent[0]["status"], 200)
        self.assertEqual(handler.libraries, ["trio"])

    async def test_rejects_without_running_a_handler(self) -> None:
        app = self.make_app()

        self.assertEqual((await self.call(app, method="GET"))[0]["status"], 405)
        for headers in (
            {"ce-type": "other"},
            {**DISPATCH_HEADERS, "ce-vssschedulename": "reindex"},
        ):
            with (
                self.subTest(headers=headers),
                self.assertLogs("vercel.schedules", level="WARNING"),
            ):
                sent = await self.call(app, headers=headers)
            self.assertEqual(sent[0]["status"], 400)
        self.assertEqual(self.reindex.runs, [])

    async def test_a_failing_handler_fails_the_firing(self) -> None:
        self.reindex.error = RuntimeError("index unavailable")

        with self.assertLogs("vercel.schedules", level="ERROR") as logs:
            sent = await self.call(self.make_app())

        self.assertEqual(sent[0]["status"], 500)
        self.assertIn('schedule "jobs.reindex" failed', logs.output[0])

    async def test_a_schedule_missing_at_runtime_fails_the_firing(self) -> None:
        app = self.make_app(Handler("cleanup"), unregistered=["jobs.reindex"])

        with self.assertLogs("vercel.schedules", level="ERROR") as logs:
            sent = await self.call(app)

        self.assertEqual(sent[0]["status"], 500)
        self.assertIn(
            'schedule "jobs.reindex": its module registered it at build but '
            "not at runtime",
            logs.output[0],
        )


class TestCreateScheduleServiceApp(unittest.TestCase):
    def modules(self, *handlers: Handler) -> dict[str, types.ModuleType]:
        class HeadersContext:
            def __init__(self, headers: Mapping[str, str]) -> None:
                self.headers = headers

            def use(self) -> contextlib.AbstractContextManager[None]:
                return contextlib.nullcontext()

        schedules_mod = types.ModuleType("vercel.schedules")
        cast("Any", schedules_mod).get_registered_schedules = lambda: handlers
        cast("Any", schedules_mod).ScheduleMetadata = types.SimpleNamespace(
            from_headers=from_headers
        )
        cast("Any", schedules_mod).ScheduleEventParseError = ParseError
        headers_mod = types.ModuleType("vercel.headers")
        cast("Any", headers_mod).HeadersContext = HeadersContext
        return {
            "vercel.schedules": schedules_mod,
            "vercel.headers": headers_mod,
        }

    def test_names_each_handler_after_the_service(self) -> None:
        reindex, cleanup = Handler("reindex"), Handler("cleanup")

        with patch.dict(sys.modules, self.modules(reindex, cleanup)):
            app = vrs.create_schedule_service_app("jobs")

        self.assertIsInstance(app, vrs._ScheduleServiceApp)
        self.assertEqual(
            cast("vrs._ScheduleServiceApp", app)._handlers,
            {"jobs.reindex": reindex, "jobs.cleanup": cleanup},
        )

    def test_serves_only_the_schedules_packed_into_its_function(self) -> None:
        reindex, cleanup = Handler("reindex"), Handler("cleanup")

        with patch.dict(sys.modules, self.modules(reindex, cleanup)):
            app = vrs.create_schedule_service_app("jobs", ["cleanup"])

        self.assertEqual(
            cast("vrs._ScheduleServiceApp", app)._handlers,
            {"jobs.cleanup": cleanup},
        )

    def test_records_the_schedules_its_module_did_not_register(self) -> None:
        with patch.dict(sys.modules, self.modules(Handler("reindex"))):
            app = vrs.create_schedule_service_app("jobs", ["reindex", "gone"])

        self.assertEqual(
            cast("vrs._ScheduleServiceApp", app)._unregistered,
            {"jobs.gone"},
        )

    def test_requires_a_registered_schedule(self) -> None:
        with (
            patch.dict(sys.modules, self.modules()),
            self.assertRaisesRegex(RuntimeError, "registered no schedules"),
        ):
            vrs.create_schedule_service_app("jobs")

    def test_requires_vercel_schedules(self) -> None:
        with (
            patch.dict(
                sys.modules, {"vercel.headers": None, "vercel.schedules": None}
            ),
            self.assertRaisesRegex(
                RuntimeError, '"vercel-schedules" is missing'
            ),
        ):
            vrs.create_schedule_service_app("jobs")

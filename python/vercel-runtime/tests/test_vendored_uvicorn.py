"""Tests for our patches to the vendored uvicorn."""

from __future__ import annotations

import asyncio
import unittest
from typing import TYPE_CHECKING, Any

from vercel_runtime._vendor import uvicorn
from vercel_runtime._vendor.uvicorn.lifespan import on

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable


class TestLifespanCancelledAfterShutdown(unittest.IsolatedAsyncioTestCase):
    async def test_does_not_report_lifespan_as_unsupported(self) -> None:
        async def app(
            scope: dict[str, Any],
            receive: Callable[[], Awaitable[dict[str, Any]]],
            send: Callable[[dict[str, Any]], Awaitable[None]],
        ) -> None:
            await receive()
            await send({"type": "lifespan.startup.complete"})
            await receive()
            await send({"type": "lifespan.shutdown.complete"})
            await asyncio.Event().wait()

        lifespan = on.LifespanOn(
            uvicorn.Config(app=app, lifespan="auto", ws="none", log_config=None)
        )
        await lifespan.startup()
        await lifespan.shutdown()

        main_tasks = asyncio.all_tasks() - {asyncio.current_task()}
        with self.assertNoLogs("uvicorn.error"):
            for task in main_tasks:
                task.cancel()
            await asyncio.gather(*main_tasks, return_exceptions=True)

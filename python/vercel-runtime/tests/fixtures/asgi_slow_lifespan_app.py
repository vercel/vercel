"""ASGI app whose lifespan startup is slow and leaves a marker when done."""

import asyncio
import os
import pathlib

import sniffio


async def app(scope, receive, send):
    if scope["type"] == "lifespan":
        while True:
            message = await receive()
            if message["type"] == "lifespan.startup":
                seconds = float(os.environ["LIFESPAN_STARTUP_SECONDS"])
                if sniffio.current_async_library() == "trio":
                    import trio

                    await trio.sleep(seconds)
                else:
                    await asyncio.sleep(seconds)
                pathlib.Path(os.environ["LIFESPAN_MARKER_PATH"]).touch()
                await send({"type": "lifespan.startup.complete"})
            elif message["type"] == "lifespan.shutdown":
                await send({"type": "lifespan.shutdown.complete"})
                return

    if scope["type"] != "http":
        return

    await send(
        {
            "type": "http.response.start",
            "status": 200,
            "headers": [(b"content-type", b"text/plain")],
        }
    )
    await send(
        {
            "type": "http.response.body",
            "body": b"ok",
            "more_body": False,
        }
    )

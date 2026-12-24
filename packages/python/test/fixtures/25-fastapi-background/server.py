import asyncio
import logging

from fastapi import BackgroundTasks, FastAPI
from vercel.cache import get_cache


logger = logging.getLogger(__name__)
app = FastAPI()


@app.get("/")
def read_root():
    return {"message": "Hello, World!"}


async def _mark_complete(ns: str, token: str):
    await asyncio.sleep(3)
    cache = get_cache(namespace=ns, sync=False)
    await cache.set(token, token, options={"ttl": 300})


async def _bg_crash(ns: str, token: str):
    logger.info(f"[background] Crashing for token: {token}")
    await asyncio.sleep(0.5)
    raise Exception(f"Intentional crash for token: {token}")


@app.get("/bg-file")
async def bg_file(ns: str, token: str, background_tasks: BackgroundTasks):
    logger.info(f"Queuing task for token: {token}")
    background_tasks.add_task(_mark_complete, ns, token)
    return {"status": "queued", "token": token}


@app.get("/bg-files-sequential")
async def bg_files_sequential(ns: str, token: str, count: int, background_tasks: BackgroundTasks):
    logger.info(f"Queuing {count} sequential tasks for token: {token}")
    for i in range(count):
        background_tasks.add_task(_mark_complete, ns, f"{token}-{i}")
    return {"status": "queued", "token": token, "count": count}


@app.get("/bg-files-concurrent")
async def bg_files_concurrent(ns: str, token: str, count: int, background_tasks: BackgroundTasks):
    logger.info(f"Queuing {count} concurrent tasks for token: {token}")
    async def orchestrate():
        await asyncio.gather(*(_mark_complete(ns, f"{token}-{i}") for i in range(count)))

    background_tasks.add_task(orchestrate)
    return {"status": "queued", "token": token, "count": count}


@app.get("/bg-crash")
async def bg_crash(ns: str, token: str, background_tasks: BackgroundTasks):
    logger.info(f"Queuing crash for token: {token}")
    background_tasks.add_task(_bg_crash, ns, token)
    return {"status": "queued", "token": token}


@app.get("/bg-status")
async def bg_status(ns: str, token: str):
    logger.info(f"Checking status for token: {token}")
    cache = get_cache(namespace=ns, sync=False)
    return "true" if await cache.get(token) == token else "false"


@app.get("/bg-logs")
async def bg_logs(ns: str, tokens: str):
    cache = get_cache(namespace=ns, sync=False)
    expected = tokens.split(",")
    values = await asyncio.gather(*(cache.get(token) for token in expected))
    completed = [token for token, value in zip(expected, values) if value == token]
    return {"status": "ok", "completed": completed, "count": f"{len(completed)} completed tasks"}

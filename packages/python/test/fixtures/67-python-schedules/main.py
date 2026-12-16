import os

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from vercel.cache import get_cache
from vercel.schedules import ScheduleNotFoundError, invoke_schedule

app = FastAPI()

SCHEDULE_NAME = "jobs.ping"


@app.get("/")
async def root():
    return {"ok": True}


@app.post("/invoke")
async def invoke():
    try:
        await invoke_schedule(SCHEDULE_NAME)
    except ScheduleNotFoundError as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)
    return {"ok": True, "schedule": SCHEDULE_NAME}


@app.get("/status")
async def status():
    key = os.environ["RANDOMNESS_ENV_VAR"]
    cache = get_cache(namespace="schedules")
    result = cache.get(key)
    if result is None:
        return JSONResponse({"ok": False, "ran": False}, status_code=404)
    return {"ok": True, "ran": True, "result": result}

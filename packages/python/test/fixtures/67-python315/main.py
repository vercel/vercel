lazy import sys
lazy from platform import python_implementation

from fastapi import FastAPI

app = FastAPI()


@app.get("/api/version")
def version():
    return {
        "major": sys.version_info.major,
        "minor": sys.version_info.minor,
        "micro": sys.version_info.micro,
        "implementation": python_implementation(),
    }

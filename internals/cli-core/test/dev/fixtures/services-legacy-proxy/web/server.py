from fastapi import FastAPI, Request

app = FastAPI()


@app.api_route("/{path:path}", methods=["GET", "POST"])
async def echo(request: Request):
    return {
        "service": "web",
        "path": request.url.path,
        "query": request.url.query,
        "proxyChecked": request.headers.get("x-proxy-checked"),
        "body": (await request.body()).decode(),
    }

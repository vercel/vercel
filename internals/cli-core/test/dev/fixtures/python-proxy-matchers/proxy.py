def proxy(environ, start_response):
    start_response("200 OK", [("Content-Type", "text/plain")])
    return [f"hi from proxy: {environ.get('PATH_INFO', '/')}".encode()]

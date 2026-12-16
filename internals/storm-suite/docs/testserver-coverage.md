# Test what Testserver doesn't serve

How Testserver works, why it doesn't serve every part of the Vercel API yet, and who to ask when your command needs a part that it doesn't serve.

## How Testserver works

Testserver runs vercel/api's services in a sandbox, from vercel/api's own code. The things those services depend on, such as databases, queues, and third-party APIs, are replaced with fakes and mocks. So when the CLI calls the API in a test, the real API code answers, and nothing reaches production.

This is why Testserver doesn't serve all of the Vercel API yet. Before it can serve a product area, such as domains or billing, that area needs its own setup: its services added and configured, fakes or mocks for what they depend on, and factories that seed its data. Each area needs this work once, and Testserver covers more areas over time.

## When your command needs an area that Testserver doesn't serve

The test fails, or it skips with a note that a service "is not on this Testserver build".

The fix belongs in vercel/api, where Testserver lives. Its `testserver/readme.md` explains how to add a service and a factory. Ask in `#project-api-testserver` on Slack before you start: the Testserver owners know what is planned, and they can help you add it.

To test your command against a vercel/api change before it merges, run the suite against that pull request's Testserver build. [Testserver builds](testserver-builds.md) says how.

## Answer the request in the test

If you can't wait for vercel/api, a test can answer one request itself, with a `proxy.fault` rule. Treat this as a stopgap. It is a mock in a real test, and it can drift from what vercel/api returns, so remove it when Testserver serves the endpoint. `test/commands/tokens/setup.ts` is an example.

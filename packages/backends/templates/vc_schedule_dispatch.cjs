// Schedule dispatcher. `applyScheduleDispatch` in @vercel/backends copies
// this file into each function of a JavaScript or TypeScript schedule service,
// with an entry that passes it a loader for the bundled entrypoint of each
// schedule the function serves. Each firing is a binary-mode CloudEvent with
// no body, as the schedule dispatch protocol describes. The dispatcher reads
// the firing's metadata from its headers and calls the default export of the
// entrypoint of the schedule the firing names.
'use strict';

const SCHEDULE_CLOUD_EVENT_TYPE = 'com.vercel.schedule.v1beta';

function unwrapDefault(value) {
  let current = value;
  for (let i = 0; i < 5; i++) {
    if (
      current &&
      typeof current === 'object' &&
      'default' in current &&
      current.default
    ) {
      current = current.default;
    } else {
      break;
    }
  }
  return current;
}

function requiredHeader(headers, name) {
  const raw = headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) {
    throw new Error(`missing the "${name}" header`);
  }
  return value;
}

function parseScheduleEvent(headers) {
  const specVersion = requiredHeader(headers, 'ce-specversion');
  if (specVersion !== '1.0') {
    throw new Error(`unsupported CloudEvent spec version "${specVersion}"`);
  }
  const eventType = requiredHeader(headers, 'ce-type');
  if (eventType !== SCHEDULE_CLOUD_EVENT_TYPE) {
    throw new Error(`unsupported CloudEvent type "${eventType}"`);
  }
  requiredHeader(headers, 'ce-source');
  const scheduledAtValue = requiredHeader(headers, 'ce-vssscheduledat');
  const metadata = {
    scheduleId: requiredHeader(headers, 'ce-vssscheduleid'),
    executionId: requiredHeader(headers, 'ce-id'),
    name: requiredHeader(headers, 'ce-vssschedulename'),
    namespace: requiredHeader(headers, 'ce-vssnamespace'),
    scheduledAt: new Date(scheduledAtValue),
    source: requiredHeader(headers, 'ce-vssschedulesource'),
    expression: requiredHeader(headers, 'ce-vssexpression'),
  };
  if (Number.isNaN(metadata.scheduledAt.getTime())) {
    throw new Error(
      `invalid "ce-vssscheduledat" timestamp "${scheduledAtValue}"`
    );
  }
  return metadata;
}

function respond(res, status) {
  res.statusCode = status;
  res.end();
}

/**
 * The function's request handler. `loaders` load the entrypoint of each
 * schedule the function serves, by the schedule's deployed name.
 */
module.exports = function createScheduleDispatch(loaders) {
  const handlers = new Map();

  // A failed load isn't kept, so the next firing loads the entrypoint again.
  function loadHandler(name) {
    let handler = handlers.get(name);
    if (!handler) {
      handler = Promise.resolve()
        .then(loaders[name])
        .then(userModule => {
          const fn = unwrapDefault(userModule);
          if (typeof fn !== 'function') {
            throw new Error(
              'the default export of its entrypoint is not a function: export the function that runs each firing'
            );
          }
          return fn;
        });
      handler.catch(() => handlers.delete(name));
      handlers.set(name, handler);
    }
    return handler;
  }

  return async function vcScheduleDispatch(req, res) {
    // A firing has no body. Drain the request so its stream completes.
    if (typeof req.resume === 'function') req.resume();

    let metadata;
    try {
      metadata = parseScheduleEvent(req.headers || {});
    } catch (err) {
      console.warn(`schedule dispatch rejected: ${err.message}`);
      respond(res, 400);
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(loaders, metadata.name)) {
      console.error(
        `schedule "${metadata.name}" is not served by this function: its build did not declare it`
      );
      respond(res, 500);
      return;
    }
    try {
      const handler = await loadHandler(metadata.name);
      const result = await handler(metadata);
      // A route handler from `handleSchedule` takes a `Request`, not the
      // firing's metadata, so it can't parse the firing and responds with an
      // error instead of running the function it wraps.
      if (result instanceof Response && result.status >= 400) {
        throw new Error(
          `the default export of its entrypoint returned a ${result.status} Response, as a route handler does when it can't parse its request: export the function that runs each firing, not \`handleSchedule(...)\``
        );
      }
    } catch (err) {
      console.error(`schedule "${metadata.name}" failed:`, err);
      respond(res, 500);
      return;
    }
    respond(res, 200);
  };
};

import type {
  QueueMarkerTriggerEvent,
  CompiledQueueTriggerEvent,
  ServiceBinding,
} from './types';

/** Valid VQS consumer group name for `subscribers` keys, up to 256 characters. */
export const SUBSCRIBER_CONSUMER_NAME_PATTERN = '^[A-Za-z0-9_-]{1,256}$';

/** Valid queue topic name or wildcard prefix pattern, like `orders` or `orders-*`. */
export const SUBSCRIBER_TOPIC_PATTERN = '^[A-Za-z0-9_-]+\\*?$';

/**
 * Bare queue trigger marker for function `triggers` or `experimentalTriggers`.
 * Compiles into `.vc-config.json`'s `triggers` until a
 * `subscribers` entry replaces it with `queue/v1` triggers.
 */
export type FunctionTriggerMarker = QueueMarkerTriggerEvent;

type SubscriberBinding = ServiceBinding & { type: 'service' };

/** Normalized topic entry for a `vercel.json#subscribers` definition. */
export interface NormalizedSubscriberTopic {
  topic: string;
  maxDeliveries?: number;
  maxConcurrency?: number;
}

/** A topic entry in `vercel.json#subscribers.<name>.topics`. */
export type SubscriberTopicConfig = string | NormalizedSubscriberTopic;

/**
 * A `vercel.json` subscriber without its name, which is its key in
 * `subscribers`. Entrypoint subscribers are built as private services before
 * Build Output.
 */
export type VercelJsonSubscriberDefinition =
  | {
      /** Build output path of the function to invoke, e.g. `api/worker`. */
      function: string;
      /** Service that owns `function`, from `services` (OPTIONAL). */
      service?: string;
      /** Topics this subscriber consumes from (REQUIRED). */
      topics: SubscriberTopicConfig[];
    }
  | {
      /** Directory of the subscriber's service; `entrypoint` is relative to it. */
      root: string;
      /**
       * With `python`, a module path like `jobs.consumer`.
       * With `node`, a JavaScript or TypeScript file like `consumer.ts`.
       */
      entrypoint: string;
      runtime: 'python' | 'node';
      /** Topics to subscribe to; optional when declared in code. */
      topics?: SubscriberTopicConfig[];
      /** Bindings to services in the same deployment. */
      bindings?: SubscriberBinding[];
    }
  | {
      /** Directory of the subscriber's service; `entrypoint` is relative to it. */
      root: string;
      /** Dockerfile or Containerfile (optionally with `#stage`) that builds the image. */
      entrypoint: string;
      /** Optional command override for the container image. */
      command?: [string, ...string[]];
      /** Topics this subscriber consumes from (REQUIRED). */
      topics: SubscriberTopicConfig[];
      /** Bindings to services in the same deployment. */
      bindings?: SubscriberBinding[];
    };

/** `vercel.json#subscribers`: subscribers keyed by consumer group name. */
export type VercelJsonSubscribers = Record<
  string,
  VercelJsonSubscriberDefinition
>;

/** A `vercel.json` subscriber with its name. */
export type VercelJsonSubscriber = {
  name: string;
} & VercelJsonSubscriberDefinition;

/** Whether a `vercel.json` subscriber runs as a service (`entrypoint`). */
export function isServiceSubscriber<T extends VercelJsonSubscriberDefinition>(
  subscriber: T
): subscriber is Extract<T, { entrypoint: string }> {
  return 'entrypoint' in subscriber;
}

/** The subscribers in `subscribers` with their names, in key order. */
export function getNamedSubscribers(
  subscribers: VercelJsonSubscribers | undefined
): VercelJsonSubscriber[] {
  return Object.entries(subscribers ?? {}).map(([name, subscriber]) => ({
    name,
    ...subscriber,
  }));
}

/** Normalize string or object topic configs into uniform objects. */
export function normalizeSubscriberTopics(
  topics: readonly SubscriberTopicConfig[]
): NormalizedSubscriberTopic[] {
  return topics.map(entry => {
    if (typeof entry === 'string') {
      return { topic: entry };
    }
    return {
      topic: entry.topic,
      ...(entry.maxDeliveries !== undefined
        ? { maxDeliveries: entry.maxDeliveries }
        : {}),
      ...(entry.maxConcurrency !== undefined
        ? { maxConcurrency: entry.maxConcurrency }
        : {}),
    };
  });
}

/**
 * Compile a subscriber's topics into Build Output `queue/v1` triggers
 * using the subscriber's name as the consumer group.
 */
export function toQueueTriggers(
  name: string,
  topics: readonly SubscriberTopicConfig[]
): CompiledQueueTriggerEvent[] {
  return normalizeSubscriberTopics(topics).map(
    ({ topic, maxDeliveries, maxConcurrency }) => ({
      type: 'queue/v1',
      topic,
      consumer: name,
      ...(maxDeliveries !== undefined ? { maxDeliveries } : {}),
      ...(maxConcurrency !== undefined ? { maxConcurrency } : {}),
    })
  );
}

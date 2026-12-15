import os

from vercel.cache import get_cache
from vercel.schedules import ScheduleMetadata, schedule


@schedule(cron="0 0 * * *")
def ping(metadata: ScheduleMetadata) -> None:
    key = os.environ["RANDOMNESS_ENV_VAR"]
    cache = get_cache(namespace="schedules")
    cache.set(
        key,
        {
            "key": key,
            "name": metadata.name,
            "namespace": metadata.namespace,
            "source": metadata.source,
            "expression": metadata.expression,
            "execution_id": metadata.execution_id,
            "schedule_id": metadata.schedule_id,
        },
        options={"ttl": 300},
    )

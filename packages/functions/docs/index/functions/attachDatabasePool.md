[**@vercel/functions**](../../README.md)

***

# Function: attachDatabasePool()

> **attachDatabasePool**(`dbPool`): `void`

Defined in: [packages/functions/src/db-connections/index.ts:549](https://github.com/vercel/vercel/blob/main/packages/functions/src/db-connections/index.ts#L549)

**`Experimental`**

Call this function right after creating a database pool with the database pool object
as argument.
This ensures that the current function instance stays alive long enough for
idle database connections to be removed from the pool.
For MongoDB idle connection cleanup, use `mongodb` 6.18.0 or later with a
positive `maxIdleTimeMS` and `minPoolSize: 0`.

## Parameters

### dbPool

`DbPool`

The database pool object. The supported pool types are:
- PostgreSQL (pg)
- MySQL2
- MariaDB
- MongoDB
- Redis (ioredis)
- Cassandra (cassandra-driver)
- postgres.js (postgres) v4 or later, with `idle_timeout` set
- OTHER: This method uses duck-typing to detect the pool type. Respectively you can
  pass in any object with a compatible interface.

## Returns

`void`

## Examples

```ts
const pgPool = new Pool({
  connectionString: process.env.DATABASE_URL,
});
attachDatabasePool(pgPool);
```

```ts
import postgres from 'postgres';

const sql = postgres(process.env.DATABASE_URL, { idle_timeout: 5 });
attachDatabasePool(sql);
```

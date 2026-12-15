-- Apply once before enabling NPM_INTEGRITY_STORE_ENABLED.
-- CLI release notes have a separate table and publication schedule.
CREATE TABLE npm_release_integrity (
  package_name text NOT NULL,
  version text NOT NULL,
  integrity text NOT NULL CHECK (integrity ~ '^sha512-[A-Za-z0-9+/]{85}[AQgw]==$'),
  source text NOT NULL CHECK (source IN ('release-manifest', 'npm-registry')),
  published_at timestamptz NOT NULL,
  PRIMARY KEY (package_name, version)
);

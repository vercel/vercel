#!/usr/bin/env bash
set -euo pipefail

# Publish saved candidate tarballs in manifest order, except that packages
# other packages depend on at runtime go first: libraries and Builders, then
# @vercel/cli-support, then the native platform packages (their binaries pin
# exact Builder versions), then @vercel/vc-native, then vercel, once npm serves
# the native platform packages to `npm install`. A publish that
# stops partway never leaves a native binary on npm without its Builders.
# The caller serializes releases; this script never scans, builds or packs the
# post-merge workspace.
# vercel and prereleases are published to canary; release.yml promotes vercel
# to latest manually. Other stable packages go straight to latest.
# NPM_PUBLISH_EXCLUDE / NPM_PUBLISH_ONLY retain the split CLI release phases.
# NPM_PUBLISH_TAG=snapshot publishes a pre-merge snapshot: every package goes to
# the `snapshot` tag, and only <version>-snapshot-<sha12> versions are accepted,
# so a real version can never be burned under that tag.
if [ "$#" -ne 1 ]; then
  echo "Usage: bash utils/npm-publish.sh <saved-package-directory>" >&2
  exit 2
fi
# A failed run can leave some versions on npm. Start a new receipt on each attempt.
receipt="${NPM_PUBLISH_RECEIPT:-}"
if [ -n "$receipt" ]; then
  : > "$receipt"
fi
payload_dir=$(cd -- "$1" && pwd)
script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
integrity_file="$script_dir/../.vercel-cli-publish-integrity"
manifest="$payload_dir/manifest.json"
registry=https://registry.npmjs.org
EXCLUDE=" $(printf '%s' "${NPM_PUBLISH_EXCLUDE:-}" | tr ',' ' ') "
ONLY=" $(printf '%s' "${NPM_PUBLISH_ONLY:-}" | tr ',' ' ') "
forced_tag="${NPM_PUBLISH_TAG:-}"
case "$forced_tag" in
  ''|snapshot) ;;
  *) echo "Unsupported NPM_PUBLISH_TAG: $forced_tag" >&2; exit 2 ;;
esac

# Validate the whole inventory before any registry mutation. Tarball filenames
# are the basenames written by the candidate packer, not workspace paths.
jq -e '
  (.sourceSha | type == "string" and test("^[a-f0-9]{40}$")) and
  (.packages | type == "array") and
  (all(.packages[];
    (.name | type == "string" and test("^(@[a-z0-9._-]+/)?[a-z0-9][a-z0-9._-]*$")) and
    (.version | type == "string" and test("^[0-9]+\\.[0-9]+\\.[0-9]+(-[a-zA-Z0-9.-]+)?(\\+[a-zA-Z0-9.-]+)?$")) and
    (.tarball | type == "string" and test("^[a-zA-Z0-9][a-zA-Z0-9._-]*\\.tgz$")) and
    (.integrity | type == "string" and test("^sha512-[A-Za-z0-9+/]{86}==$"))
  )) and
  (([.packages[].name] | unique | length) == (.packages | length)) and
  (([.packages[].tarball] | unique | length) == (.packages | length))
' "$manifest" >/dev/null || { echo "Invalid saved npm manifest" >&2; exit 1; }
if [ -n "$forced_tag" ] && ! jq -e 'all(.packages[]; .version | test("snapshot-[a-f0-9]{12}$"))' "$manifest" >/dev/null; then
  echo "NPM_PUBLISH_TAG=$forced_tag requires every package to be a snapshot version" >&2
  exit 1
fi
source_sha=$(jq -r '.sourceSha' "$manifest")
packages=$(jq -r '
  def rank:
    if .name == "vercel" then 4
    elif .name == "@vercel/vc-native" then 3
    elif (.name | startswith("@vercel/vc-native-")) then 2
    elif .name == "@vercel/cli-support" then 1
    else 0 end;
  .packages | sort_by(rank) | .[] | [.name, .version, .tarball, .integrity] | @tsv
' "$manifest")
if [ -z "$packages" ]; then
  echo "No publishable packages found."
  exit 0
fi
# npm can serve a large native package minutes after a small one published
# later, so vercel@<version> could install without its platform package and
# its launcher's download of it would get a 404. vercel waits for them.
native_packages=$(jq -r '
  .packages[] | select(.name | startswith("@vercel/vc-native-")) |
  [.name, .version] | @tsv
' "$manifest")
wait_attempts="${NPM_PUBLISH_WAIT_ATTEMPTS:-60}"
wait_interval="${NPM_PUBLISH_WAIT_INTERVAL:-15}"
if ! [[ "$wait_attempts" =~ ^[1-9][0-9]*$ && "$wait_interval" =~ ^[0-9]+$ ]]; then
  echo "NPM_PUBLISH_WAIT_ATTEMPTS and NPM_PUBLISH_WAIT_INTERVAL must be whole numbers" >&2
  exit 2
fi
# Check every saved file before the first npm write, including on a partial retry.
node --input-type=module - "$manifest" <<'NODE'
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const path = process.argv[2];
const { packages } = JSON.parse(await readFile(path, 'utf8'));
for (const { name, version, tarball, integrity } of packages) {
  const file = join(dirname(path), tarball);
  if (!(await lstat(file)).isFile()) throw new Error(`Expected a regular tarball: ${tarball}`);
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (`sha512-${hash.digest('base64')}` !== integrity) {
    throw new Error(`Saved tarball hash mismatch for ${name}@${version}`);
  }
}
NODE

lookup_dir=$(mktemp -d)
trap 'rm -rf "$lookup_dir"' EXIT

# Return 0 with the version, 1 ONLY on HTTP 404, and 2 on any other failure.
# Public metadata only: no tarball downloads, checksum comparisons or npm credentials.
registry_version() {
  local name="$1" selector="$2" encoded status version
  encoded=$(jq -rn --arg name "$name" '$name | @uri')
  if ! status=$(curl --disable --silent --show-error --retry 0 --connect-timeout 15 --max-time 60 \
    --output "$lookup_dir/metadata.json" --write-out '%{http_code}' \
    "$registry/$encoded/$selector"); then
    echo "Registry lookup failed: $name@$selector" >&2
    return 2
  fi
  case "$status" in
    404) return 1 ;;
    200) ;;
    *) echo "Registry lookup failed: $name@$selector (HTTP $status)" >&2; return 2 ;;
  esac
  if ! version=$(jq -er --arg name "$name" --arg selector "$selector" '
    select(.name == $name) | .version | select(type == "string" and length > 0) |
    select($selector == "latest" or . == $selector)
  ' "$lookup_dir/metadata.json"); then
    echo "Invalid registry metadata: $name@$selector" >&2
    return 2
  fi
  printf '%s\n' "$version"
}

# Wait until `npm install` can resolve name@version: the abbreviated packument
# it reads, which the registry CDN caches apart from the full one, lists the
# version. npm silently skips an optional dependency it can't resolve. The
# request uses the path and Accept header npm sends (pacote: the name with
# only its `/` escaped as `%2f`), so it reads the CDN entry npm install would.
# Return 1 when it never does.
npm_install_accept='application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*'
wait_installable() {
  local name="$1" version="$2" status attempt
  for ((attempt = 1; attempt <= wait_attempts; attempt++)); do
    if status=$(curl --disable --silent --show-error --retry 0 --connect-timeout 15 --max-time 60 \
      --header "Accept: $npm_install_accept" \
      --output "$lookup_dir/packument.json" --write-out '%{http_code}' \
      "$registry/${name/\//%2f}") && [ "$status" = 200 ] &&
      jq -e --arg version "$version" '.versions[$version]' \
        "$lookup_dir/packument.json" >/dev/null 2>&1; then
      return 0
    fi
    if [ "$attempt" -lt "$wait_attempts" ]; then
      echo "waiting: npm install can't resolve $name@$version yet (attempt $attempt of $wait_attempts)"
      sleep "$wait_interval"
    fi
  done
  # An error annotation, so the Slack release failure alert can quote it.
  echo "::error::Timed out waiting for npm install to resolve $name@$version; vercel is not published" >&2
  return 1
}

# SemVer precedence without installing dependencies in the publishing job.
# Build metadata is ignored; a stable version outranks its prereleases.
publish_tag() {
  node - "$1" "$2" "$source_sha" <<'NODE'
const [latest, candidate, sha] = process.argv.slice(2);
function parse(value) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.exec(value);
  if (!match) throw new Error(`Invalid registry/candidate version: ${value}`);
  const pre = match[4]?.split('.') || [];
  if (pre.some(id => /^0\d+$/.test(id))) throw new Error(`Invalid prerelease: ${value}`);
  return { core: match.slice(1, 4).map(BigInt), pre };
}
function compare(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i] ? 1 : -1;
  }
  if (!a.pre.length || !b.pre.length) return Number(!a.pre.length) - Number(!b.pre.length);
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn !== yn) return xn ? -1 : 1;
    return (xn ? BigInt(x) > BigInt(y) : x > y) ? 1 : -1;
  }
  return 0;
}
const target = parse(candidate);
console.log(latest && compare(parse(latest), target) > 0 ? `release-${sha}` : 'latest');
NODE
}

# A previous attempt can publish any package before it stops.
# Only credit that version if npm serves the approved digest.
same_saved_bytes() {
  local name="$1" version="$2" expected="$3" actual
  actual=$(jq -r '.dist.integrity // ""' "$lookup_dir/metadata.json")
  if [ "$actual" = "$expected" ]; then
    return 0
  fi
  echo "$name@$version is on npm with different bytes ($actual), not the saved release tarball ($expected)" >&2
  return 1
}

published=0
skipped=0
while IFS=$'\t' read -r name version tarball integrity; do
  case "$EXCLUDE" in
    *" $name "*)
      echo "skip: $name@$version (excluded by NPM_PUBLISH_EXCLUDE)"
      skipped=$((skipped + 1)); continue ;;
  esac
  if [ -n "${ONLY// /}" ]; then
    case "$ONLY" in
      *" $name "*) ;;
      *) echo "skip: $name@$version (not in NPM_PUBLISH_ONLY)"
         skipped=$((skipped + 1)); continue ;;
    esac
  fi

  if registry_version "$name" "$version" >/dev/null; then
    same_saved_bytes "$name" "$version" "$integrity" || exit 1
    echo "skip: $name@$version (already published)"
    skipped=$((skipped + 1))
  else
    status=$?
    [ "$status" -eq 1 ] || exit "$status"
    core=${version%%+*}
    if [ -n "$forced_tag" ]; then
      tag=$forced_tag
    elif [ "$name" = vercel ] || [ "$core" != "${core%%-*}" ]; then
      tag=canary
    else
      if latest=$(registry_version "$name" latest); then
        :
      else
        status=$?
        [ "$status" -eq 1 ] || exit "$status"
        latest=''
      fi
      tag=$(publish_tag "$latest" "$version")
    fi
    if [ "$name" = vercel ] && [ -n "$native_packages" ]; then
      while IFS=$'\t' read -r native_name native_version; do
        # A native package left out by NPM_PUBLISH_EXCLUDE is not waited on.
        case "$EXCLUDE" in
          *" $native_name "*)
            echo "not waiting: $native_name@$native_version (excluded by NPM_PUBLISH_EXCLUDE)"
            continue ;;
        esac
        wait_installable "$native_name" "$native_version" || exit 1
      done <<< "$native_packages"
    fi
    echo "publishing: $name@$version (tag: $tag)"
    # npm provides OIDC trusted publishing. Never repack or retry a mutation.
    if (cd "$payload_dir" && npm publish "$payload_dir/$tarball" \
      --ignore-scripts --fetch-retries=0 --access public --registry="$registry" --tag "$tag"); then
      published=$((published + 1))
    elif registry_version "$name" "$version" >/dev/null; then
      # A failed response can still mean that npm published the package.
      same_saved_bytes "$name" "$version" "$integrity" || exit 1
      echo "skip: $name@$version (exists after failed publish)"
      skipped=$((skipped + 1))
    else
      echo "Publish failed and exact version could not be confirmed: $name@$version" >&2
      exit 1
    fi
  fi

  if [ -n "$receipt" ]; then
    printf '%s\t%s\t%s\n' "$name" "$version" "$integrity" >> "$receipt"
  fi

  # vercel on npm is now known to be the saved tarball (published here, or an
  # existing version with the same integrity), so record it for acceptance.
  if [ "$name" = vercel ]; then
    printf '%s\n' "$integrity" > "$integrity_file"
    echo "Recorded vercel@$version tarball integrity: $integrity"
    if [ -n "${GITHUB_ENV:-}" ]; then
      echo "VERCEL_CLI_PUBLISH_INTEGRITY=$integrity" >> "$GITHUB_ENV"
    fi
  fi
done <<< "$packages"

echo ""
echo "Done. Published $published packages, skipped $skipped."

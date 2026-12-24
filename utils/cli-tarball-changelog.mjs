import { extractChangelogEntry } from './prepare-version-candidate.mjs';

// The snapshot build changes package versions after Changesets writes the notes.
export function cliTarballChangelog(name, version, history) {
  const candidate = version.replace(/[-.]snapshot-[a-f0-9]{12}$/, '');
  const notes = extractChangelogEntry(history, candidate);
  return `# ${name}\n\n## ${version}${notes.slice(`## ${candidate}`.length)}\n`;
}

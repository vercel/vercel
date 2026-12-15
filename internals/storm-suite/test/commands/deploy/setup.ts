import { jsonBody } from '../../../src/requests.ts';
import { expect, type ProxyRequestRecord } from '../../../src/test.ts';

/**
 * The file paths of each deployment creation the CLI sent. The first one can
 * fail with `missing_files`; the CLI then uploads the files and sends it again.
 */
export function createdFiles(
  requests: readonly ProxyRequestRecord[]
): string[][] {
  return requests
    .filter(q => q.method === 'POST' && q.path === '/v13/deployments')
    .map(q => {
      expect(q.query).toMatchObject({ prebuilt: '1' });
      const { files } = jsonBody(q.requestBody) as {
        files: { file: string }[];
      };
      return files.map(f => f.file).sort();
    });
}

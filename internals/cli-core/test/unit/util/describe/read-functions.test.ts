import { describe, expect, it } from 'vitest';
import fs from 'fs-extra';
import { join } from 'path';
import { tmpdir } from 'os';
import { readFunctions } from '../../../../src/util/describe/vendor/build-container/container/src/utils/build-output-api/functions/read-functions';

const schedule = [{ type: 'schedule/v1beta' }];

async function withFunctionOutput(
  config: Record<string, unknown>,
  run: (outputDir: string) => Promise<void>
) {
  const outputDir = await fs.mkdtemp(join(tmpdir(), 'read-functions-'));
  try {
    const target = join(outputDir, 'functions/a.func');
    await fs.outputJSON(join(target, '.vc-config.json'), {
      runtime: 'nodejs22.x',
      handler: 'index.js',
      ...config,
    });
    await fs.outputFile(
      join(target, 'index.js'),
      'exports.handler = () => {};'
    );
    await run(outputDir);
  } finally {
    await fs.remove(outputDir);
  }
}

describe('readFunctions', () => {
  it.each([
    'triggers',
    'experimentalTriggers',
  ])('reads %s as the Lambda experimental triggers', async key => {
    await withFunctionOutput({ [key]: schedule }, async outputDir => {
      const { lambdas } = await readFunctions({
        outputDir,
        repoRootPath: outputDir,
      });
      const lambda = lambdas.get('a');
      expect(lambda?.experimentalTriggers).toEqual(schedule);
      expect(lambda).not.toHaveProperty('triggers');
    });
  });

  it('rejects a function config that sets both triggers and experimentalTriggers', async () => {
    await withFunctionOutput(
      { triggers: schedule, experimentalTriggers: schedule },
      async outputDir => {
        await expect(
          readFunctions({ outputDir, repoRootPath: outputDir })
        ).rejects.toMatchObject({ code: 'INVALID_FUNCTION_OUTPUT' });
      }
    );
  });
});

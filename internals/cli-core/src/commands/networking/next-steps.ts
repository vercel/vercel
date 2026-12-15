import { quoteShellArg } from '../../util/pagination';
import type { JsonNextStep } from '../../util/json-output';
import { packageName } from '../../util/pkg-name';
import { ENDPOINT_OPERATIONS, type Operation } from './shared';
import type { Target } from './target';

export function nextCommand(
  target: Target,
  action: Operation,
  args: string[] = [],
  when?: string
): JsonNextStep {
  const argv = [
    packageName,
    'networking',
    'privatelink',
    action,
    ...args.map((value, index) =>
      index === 0 && ENDPOINT_OPERATIONS.has(action)
        ? safeSelector(value, '<ENDPOINT>')
        : value
    ),
    `--${target.scope}`,
    safeSelector(
      target.id,
      target.scope === 'project' ? '<PROJECT>' : '<NETWORK>'
    ),
    '--scope',
    safeSelector(target.teamId, '<TEAM>'),
  ];

  return { argv, command: formatCommand(argv), ...(when ? { when } : {}) };
}

export function createCommand(target: Target, when?: string): JsonNextStep {
  return nextCommand(
    target,
    'create',
    [
      '<NAME>',
      '--aws-service-name',
      '<AWS_SERVICE_NAME>',
      ...(target.scope === 'project' ? ['--region', '<REGION>'] : []),
    ],
    when
  );
}

export function safeSelector(value: string, placeholder: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9_./:@=-]*$/.test(value) ? value : placeholder;
}

export function formatCommand(argv: string[]): string {
  return argv
    .map(value => (/^<[A-Z_]+>$/.test(value) ? value : quoteShellArg(value)))
    .join(' ');
}

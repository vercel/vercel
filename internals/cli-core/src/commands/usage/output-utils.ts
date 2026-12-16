import chalk from 'chalk';
import { DateTime } from 'luxon';
import output from '../../output-manager';
import type { ServiceAggregation, UsageData } from './types';
import { formatUsageAmount } from './format';

export function formatServiceName(
  name: string,
  service: Pick<ServiceAggregation, 'included'>
): string {
  return service.included ? `${name} (Flat Rate CDN)` : name;
}

export function formatServiceCost(
  service: Pick<ServiceAggregation, 'included' | 'cost'>,
  costUnit: UsageData['costUnit']
): string {
  return service.included
    ? 'Included'
    : formatUsageAmount(service.cost, costUnit);
}

export function isEmptyService(service: ServiceAggregation): boolean {
  if (service.category === 'subscription') {
    return service.cost === 0;
  }
  return service.quantity === 0 && service.cost === 0;
}

export function visibleServices(
  services: Map<string, ServiceAggregation>
): [string, ServiceAggregation][] {
  return [...services.values()]
    .filter(service => !isEmptyService(service))
    .map(service => [service.name, service]);
}

export function outputUsageHeader(
  data: UsageData,
  title: string,
  elapsedSuffix: string
): void {
  const { log } = output;
  log(
    `${title} for ${
      data.scopeKind === 'organization'
        ? chalk.bold(data.contextName)
        : `${data.contextType} ${chalk.bold(data.contextName)}`
    } ${elapsedSuffix}`
  );
  log('');
  if (data.usingDefaults) {
    log(
      `${chalk.gray('Billing cycle:')} ${formatRange(data.fromDisplay, data.toDisplay)}`
    );
  } else {
    log(
      `${chalk.gray('Period:')} ${formatRange(data.fromDisplay, data.toDisplay)}`
    );
  }
  log(
    chalk.gray(
      `Accrued through ${formatDate(data.usageThrough)} in ${data.costUnit === 'managed_infrastructure_units' ? 'MIUs' : 'USD'}, before credits and discounts.`
    )
  );
  log('');
}

export function outputHiddenServicesHint(hiddenCount: number): void {
  if (hiddenCount <= 0) return;
  output.log(
    chalk.gray(
      `${hiddenCount} ${hiddenCount === 1 ? 'service' : 'services'} with no usage hidden. Add --json to include ${hiddenCount === 1 ? 'it' : 'them'}.`
    )
  );
}

export function formatRange(from: string, to: string): string {
  const start = parseDate(from);
  const end = parseDate(to);
  if (!start || !end) return `${from} to ${to}`;

  const sameYear = start.year === end.year;
  const startText = start.toFormat(sameYear ? 'LLL d' : 'LLL d, yyyy');
  return `${startText}–${end.toFormat('LLL d, yyyy')}`;
}

export function formatDate(value: string): string {
  return parseDate(value)?.toFormat('LLL d, yyyy') ?? value;
}

function parseDate(value: string): DateTime | null {
  const date = DateTime.fromISO(value, { zone: 'utc' });
  return date.isValid ? date : null;
}

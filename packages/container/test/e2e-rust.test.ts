import { registerRuntimeFixtures } from './e2e-helpers';

registerRuntimeFixtures('rust', [
  '00-http',
  '01-axum',
  '02-services',
  '03-configured-commands',
]);

import { registerRuntimeFixtures } from './e2e-helpers';

registerRuntimeFixtures('go', [
  '00-net-http',
  '01-gin',
  '02-chi',
  '03-vendor',
  '04-services',
  '05-configured-commands',
  '06-cgo',
]);

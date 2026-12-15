import { registerRuntimeFixtures } from './e2e-helpers';

registerRuntimeFixtures('ruby', [
  '00-rack',
  '01-rails-esbuild',
  '02-services',
  '03-rails-welcome',
  '04-configured-commands',
]);

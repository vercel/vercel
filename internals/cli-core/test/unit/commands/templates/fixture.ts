import type { TemplateCatalogEntry } from '../../../../src/commands/templates/catalog-schema';

export const template: TemplateCatalogEntry = {
  id: 'contentful-id',
  slug: 'starter',
  name: 'Starter',
  description: 'A starter',
  framework: ['Next.js'],
  type: ['Starter'],
  thumbnailUrl: '',
  kind: 'application',
  deployment: { eligible: true, reasons: [] },
  manifest: {
    version: 1,
    source: { url: 'https://github.com/acme/source' },
    projects: [{ name: 'starter', rootDirectory: '' }],
    requiredEnv: [],
    resources: [],
    microfrontends: false,
  },
};

import { frameworkList } from '@vercel/frameworks';
import { detectFrameworkRecord, detectFrameworks } from '../src';
import VirtualFilesystem from './virtual-file-system';

describe('detectFrameworkRecord', () => {
  it('Do not detect anything', async () => {
    const fs = new VirtualFilesystem({
      'README.md': '# hi',
      'api/cheese.js': 'export default (req, res) => res.end("cheese");',
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe(undefined);
  });

  it('Detects a framework record with a matchPackage detector', async () => {
    const fs = new VirtualFilesystem({
      'package.json': JSON.stringify({
        dependencies: {
          next: '9.0.0',
        },
      }),
    });

    const frameworkRecord = await detectFrameworkRecord({ fs, frameworkList });
    if (!frameworkRecord) {
      throw new Error(
        '`frameworkRecord` was not detected, expected "nextjs" frameworks object'
      );
    }
    expect(frameworkRecord.slug).toBe('nextjs');
    expect(frameworkRecord.name).toBe('Next.js');
    expect(frameworkRecord.detectedVersion).toBe('9.0.0');
  });

  it('Detects a framework record with a matchPackage detector with slashes', async () => {
    const fs = new VirtualFilesystem({
      'package.json': JSON.stringify({
        dependencies: {
          '@ionic/angular': '5.0.0',
        },
      }),
    });

    const frameworkRecord = await detectFrameworkRecord({ fs, frameworkList });
    if (!frameworkRecord) {
      throw new Error(
        '`frameworkRecord` was not detected, expected "ionic-angular" frameworks object'
      );
    }
    expect(frameworkRecord.slug).toBe('ionic-angular');
    expect(frameworkRecord.detectedVersion).toBe('5.0.0');
  });

  it('Detect first framework version found', async () => {
    const fs = new VirtualFilesystem({
      'package.json': JSON.stringify({
        dependencies: {
          'nuxt-edge': '3.0.0',
          nuxt3: '2.0.0',
          nuxt: '1.0.0',
        },
      }),
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('nuxtjs');
    expect(framework?.detectedVersion).toBe('1.0.0');
  });

  it('Detect frameworks based on ascending order in framework list', async () => {
    const fs = new VirtualFilesystem({
      'package.json': JSON.stringify({
        dependencies: {
          next: '9.0.0',
          gatsby: '4.18.0',
        },
      }),
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('nextjs');
  });

  it('Detect Nuxt.js', async () => {
    const fs = new VirtualFilesystem({
      'package.json': JSON.stringify({
        dependencies: {
          nuxt: '1.0.0',
        },
      }),
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('nuxtjs');
  });

  it('Detect Nuxt.js edge', async () => {
    const fs = new VirtualFilesystem({
      'package.json': JSON.stringify({
        dependencies: {
          'nuxt-edge': '1.0.0',
        },
      }),
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('nuxtjs');
  });

  it('Detect Gatsby', async () => {
    const fs = new VirtualFilesystem({
      'package.json': JSON.stringify({
        dependencies: {
          gatsby: '1.0.0',
        },
      }),
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('gatsby');
  });

  it('Detect Hugo #1', async () => {
    const fs = new VirtualFilesystem({
      'config.yaml': 'baseURL: http://example.org/',
      'content/post.md': '# hello world',
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('hugo');
  });

  it('Detect Hugo #2', async () => {
    const fs = new VirtualFilesystem({
      'config.json': '{ "baseURL": "http://example.org/" }',
      'content/post.md': '# hello world',
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('hugo');
  });

  it('Detect Hugo #3', async () => {
    const fs = new VirtualFilesystem({
      'config.toml': 'baseURL = "http://example.org/"',
      'content/post.md': '# hello world',
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('hugo');
  });

  it('Detect Jekyll', async () => {
    const fs = new VirtualFilesystem({
      '_config.yml': 'config',
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('jekyll');
  });

  it('Detect Middleman', async () => {
    const fs = new VirtualFilesystem({
      'config.rb': 'config',
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('middleman');
  });

  it('Detect Scully', async () => {
    const fs = new VirtualFilesystem({
      'package.json': JSON.stringify({
        dependencies: {
          '@angular/cli': 'latest',
          '@scullyio/init': 'latest',
        },
      }),
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('scully');
  });

  it('Detect Zola', async () => {
    const fs = new VirtualFilesystem({
      'config.toml': 'base_url = "/"',
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('zola');
  });

  describe('Detect Sanity', () => {
    describe('v2', () => {
      it('detects', async () => {
        const fs = new VirtualFilesystem({
          'sanity.json': '',
          'package.json': JSON.stringify({
            scripts: {
              start: 'sanity start',
              build: 'sanity build',
            },
            dependencies: {
              '@sanity/core': '^2.26',
              '@sanity/default-layout': '^2.26',
              '@sanity/default-login': '^2.26',
              '@sanity/desk-tool': '^2.26',
              '@sanity/vision': '^2.26',
              'prop-types': '^15.7',
              react: '^17.0',
              'react-dom': '^17.0',
              'styled-components': '^5.2',
            },
            devDependencies: {
              '@sanity/cli': '^2.26',
            },
          }),
        });

        const framework = await detectFrameworkRecord({ fs, frameworkList });
        expect(framework?.slug).toBe('sanity-v2');
      });
    });

    describe('v3', () => {
      it('detects', async () => {
        const fs = new VirtualFilesystem({
          'sanity.config.ts': '',
          'package.json': JSON.stringify({
            dependencies: {
              '@sanity/vision': '^3.55.0',
              react: '^18.2.0',
              'react-dom': '^18.2.0',
              'react-icons': '^3.11.0',
              sanity: '^3.55.0',
              'styled-components': '^6.1.8',
            },
            devDependencies: {
              '@sanity/eslint-config-studio': '^4.0.0',
              '@types/react': '^18.0.25',
              eslint: '^8.6.0',
              prettier: '^3.0.2',
              typescript: '^5.1.6',
            },
          }),
        });

        const framework = await detectFrameworkRecord({ fs, frameworkList });
        expect(framework?.slug).toBe('sanity');
      });
    });

    describe('v4', () => {
      it('detects', async () => {
        const fs = new VirtualFilesystem({
          'sanity.config.ts': '',
          'package.json': JSON.stringify({
            dependencies: {
              '@sanity/vision': '^4.20.0',
              react: '^19.0.4',
              'react-dom': '^19.0.4',
              sanity: '^4.20.0',
              'styled-components': '^6.1.8',
            },
            devDependencies: {
              '@types/react': '^19.2.7',
              typescript: '^5.8.3',
            },
          }),
        });

        const framework = await detectFrameworkRecord({ fs, frameworkList });
        expect(framework?.slug).toBe('sanity');
      });
    });

    describe('v5', () => {
      it('detects', async () => {
        const fs = new VirtualFilesystem({
          'sanity.config.ts': '',
          'package.json': JSON.stringify({
            dependencies: {
              '@sanity/vision': '^5.17.0',
              react: '^19.2.4',
              'react-dom': '^19.2.4',
              sanity: '^5.17.0',
              'styled-components': '^6.3.12',
            },
            devDependencies: {
              '@types/react': '^19.2.14',
              typescript: '^5.9.3',
            },
          }),
        });

        const framework = await detectFrameworkRecord({ fs, frameworkList });
        expect(framework?.slug).toBe('sanity');
      });
    });
  });

  it('Detects Hono', async () => {
    const fs = new VirtualFilesystem({
      'package.json': JSON.stringify({
        dependencies: {
          hono: 'latest',
        },
        devDependencies: {
          eslint: '^8.6.0',
          prettier: '^3.0.2',
          typescript: '^5.1.6',
        },
      }),
      'index.ts':
        'import { Hono } from "hono";\n\nconst app = new Hono();\n\nexport default app;',
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('hono');
  });

  it('Detects h3', async () => {
    const fs = new VirtualFilesystem({
      'package.json': JSON.stringify({
        dependencies: {
          h3: 'latest',
        },
        devDependencies: {
          eslint: '^8.6.0',
          prettier: '^3.0.2',
          typescript: '^5.1.6',
        },
      }),
      'index.ts':
        'import { H3 } from "h3";\nconst app = new H3();\n app.get("/", () => "Hello World!");\nexport default app;',
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('h3');
  });

  it('Detects NestJS', async () => {
    const fs = new VirtualFilesystem({
      'package.json': JSON.stringify({
        dependencies: {
          '@nestjs/core': 'latest',
        },
        devDependencies: {
          eslint: '^8.6.0',
          prettier: '^3.0.2',
          typescript: '^5.1.6',
        },
      }),
      'src/main.ts':
        'import { NestFactory } from "@nestjs/core";\nimport { AppModule } from "./app.module";\n\nasync function bootstrap() {\n  const app = await NestFactory.create(AppModule);\n  await app.listen(3000);\n}\nbootstrap();',
    });

    const framework = await detectFrameworkRecord({ fs, frameworkList });
    expect(framework?.slug).toBe('nestjs');
  });

  describe('NestJS supersedes its platform adapters', () => {
    const nestMain =
      'import { NestFactory } from "@nestjs/core";\nimport { AppModule } from "./app.module";\n\nasync function bootstrap() {\n  const app = await NestFactory.create(AppModule);\n  await app.listen(3000);\n}\nbootstrap();';

    it.each([
      [
        'express wrapper in src/index.ts',
        { '@nestjs/core': 'latest', express: 'latest' },
        {
          'src/main.ts': nestMain,
          'src/index.ts':
            'import express from "express";\nimport { NestFactory } from "@nestjs/core";',
        },
      ],
      [
        'express-only src/app.ts',
        { '@nestjs/core': 'latest', express: 'latest' },
        {
          'src/main.ts': nestMain,
          'src/app.ts': 'import express from "express";',
        },
      ],
      [
        'root server.ts importing express and nest',
        { '@nestjs/core': 'latest', express: 'latest' },
        {
          'server.ts':
            'import express from "express";\nimport { NestFactory } from "@nestjs/core";',
        },
      ],
      [
        'fastify import in src/server.ts',
        { '@nestjs/core': 'latest', fastify: 'latest' },
        {
          'src/main.ts': nestMain,
          'src/server.ts': 'import Fastify from "fastify";',
        },
      ],
    ])('detects only NestJS with %s', async (_name, dependencies, files) => {
      const fs = new VirtualFilesystem({
        'package.json': JSON.stringify({ dependencies }),
        ...files,
      });

      const framework = await detectFrameworkRecord({ fs, frameworkList });
      expect(framework?.slug).toBe('nestjs');

      const frameworks = await detectFrameworks({ fs, frameworkList });
      expect(frameworks.map(f => f.slug)).toEqual(['nestjs']);
    });
  });
});

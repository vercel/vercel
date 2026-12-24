import os from 'node:os';
import { spawn } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  describe,
  expect,
  it,
  vi,
  beforeAll,
  beforeEach,
  afterAll,
  afterEach,
} from 'vitest';
import { TelemetryEventStore } from '../../src/util/telemetry';
import { RootTelemetryClient } from '../../src/util/telemetry/root';
import output from '../../src/output-manager';

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: vi.fn(() => ({
      on: vi.fn(),
      stdin: { on: vi.fn(), end: vi.fn() },
      unref: vi.fn(),
    })),
  };
});

import '../mocks/matchers/index';

beforeEach(() => {
  vi.unstubAllEnvs();
});

describe('main', () => {
  describe('telemetry', () => {
    beforeAll(() => {
      output.initialize({
        debug: true,
      });
    });

    afterAll(() => {
      output.initialize({
        debug: false,
      });
      vi.restoreAllMocks();
    });

    it('tracks number of cpus', () => {
      vi.spyOn(os, 'cpus').mockImplementation(() => [
        {
          model: 'mock',
          speed: 0,
          times: {
            user: 0,
            nice: 0,
            sys: 0,
            idle: 0,
            irq: 0,
          },
        },
      ]);
      const telemetryEventStore = new TelemetryEventStore({
        isDebug: true,
        config: {},
      });

      const telemetry = new RootTelemetryClient({
        opts: {
          store: telemetryEventStore,
        },
      });
      telemetry.trackCPUs();
      expect(telemetryEventStore).toHaveTelemetryEvents([
        { key: 'cpu_count', value: '1' },
      ]);
    });

    it('tracks platform', () => {
      vi.spyOn(os, 'platform').mockImplementation(() => 'linux');

      const telemetryEventStore = new TelemetryEventStore({
        isDebug: true,
        config: {},
      });

      const telemetry = new RootTelemetryClient({
        opts: {
          store: telemetryEventStore,
        },
      });
      telemetry.trackPlatform();
      expect(telemetryEventStore).toHaveTelemetryEvents([
        { key: 'platform', value: 'linux' },
      ]);
    });

    it('tracks arch', () => {
      vi.spyOn(os, 'arch').mockImplementation(() => 'x86');

      const telemetryEventStore = new TelemetryEventStore({
        isDebug: true,
        config: {},
      });

      const telemetry = new RootTelemetryClient({
        opts: {
          store: telemetryEventStore,
        },
      });
      telemetry.trackArch();
      expect(telemetryEventStore).toHaveTelemetryEvents([
        { key: 'arch', value: 'x86' },
      ]);
    });

    describe('version', () => {
      it('tracks nothing when version is empty', () => {
        const telemetryEventStore = new TelemetryEventStore({
          isDebug: true,
          config: {},
        });

        const telemetry = new RootTelemetryClient({
          opts: {
            store: telemetryEventStore,
          },
        });

        telemetry.trackVersion(undefined);
        expect(telemetryEventStore).toHaveTelemetryEvents([]);
      });

      it('tracks version', () => {
        const telemetryEventStore = new TelemetryEventStore({
          isDebug: true,
          config: {},
        });

        const telemetry = new RootTelemetryClient({
          opts: {
            store: telemetryEventStore,
          },
        });

        telemetry.trackVersion('1.0.0');
        expect(telemetryEventStore).toHaveTelemetryEvents([
          { key: 'version', value: '1.0.0' },
        ]);
      });
    });

    describe('tracking enabled', () => {
      it('is false when VERCEL_TELEMETRY_DISABLED set', () => {
        const configThatWillBeIgnoredAnyway = {
          enabled: true,
        };

        vi.stubEnv('VERCEL_TELEMETRY_DISABLED', '1');

        const telemetryEventStore = new TelemetryEventStore({
          isDebug: true,
          config: configThatWillBeIgnoredAnyway,
        });

        expect(telemetryEventStore.enabled).toBe(false);
      });
    });

    describe('save', () => {
      describe('when VERCEL_TELEMETRY_DEBUG is disabled', () => {
        describe('when output debug is disabled', () => {
          beforeEach(() => {
            output.initialize({
              debug: false,
            });
            vi.stubEnv('VERCEL_TELEMETRY_DISABLED', undefined);
          });
          afterEach(() => {
            output.initialize({
              debug: true,
            });
          });
          it('sends the event to the subprocess with the expected payload', async () => {
            const telemetryEventStore = new TelemetryEventStore({
              isDebug: false,
              config: {},
            });
            const spy = vi
              .spyOn(telemetryEventStore, 'sendToSubprocess')
              .mockImplementation(async () => {
                // Prevent the actual call to the subprocess from happening
              });

            const telemetry = new RootTelemetryClient({
              opts: {
                store: telemetryEventStore,
              },
            });
            telemetry.trackPlatform();
            telemetry.trackArch();

            await telemetryEventStore.save();

            expect(spy).toHaveBeenCalledWith(
              expect.objectContaining({
                headers: expect.objectContaining({
                  'x-vercel-cli-topic-id': 'generic',
                  'x-vercel-cli-session-id': expect.any(String),
                }),
                body: expect.arrayContaining([
                  expect.objectContaining({
                    event_time: expect.any(Number),
                    id: expect.any(String),
                    key: expect.any(String),
                    value: expect.any(String),
                    team_id: expect.any(String),
                  }),
                ]),
              }),
              expect.any(Boolean)
            );
          });

          it('does not send when the config is disabled during the run', async () => {
            const telemetryEventStore = new TelemetryEventStore({
              isDebug: false,
              config: { enabled: true },
            });
            const spy = vi
              .spyOn(telemetryEventStore, 'sendToSubprocess')
              .mockResolvedValue();
            new RootTelemetryClient({
              opts: { store: telemetryEventStore },
            }).trackPlatform();

            telemetryEventStore.updateConfig({ enabled: false });
            await telemetryEventStore.save();

            expect(spy).not.toHaveBeenCalled();
          });
        });
      });
    });

    describe('sendToSubprocess', () => {
      const launchKey = Symbol.for('vercel.cli.launch');
      const payload = {
        invocationId: 'original-command',
        headers: { 'x-vercel-cli-session-id': 'session' },
        body: [
          {
            id: 'event-id',
            event_time: 1_000,
            invocation_id: 'original-command',
            key: 'arch',
            value: 'arm64',
          },
        ],
      };

      beforeEach(() => {
        vi.mocked(spawn).mockClear();
        Reflect.deleteProperty(globalThis, launchKey);
      });

      afterEach(() => {
        Reflect.deleteProperty(globalThis, launchKey);
        vi.unstubAllEnvs();
      });

      it('re-invokes the CLI script through Node when running from source', async () => {
        const telemetryEventStore = new TelemetryEventStore({
          isDebug: false,
          config: {},
          globalConfigDir: '/isolated/config',
        });

        await telemetryEventStore.sendToSubprocess(payload, false);

        expect(spawn).toHaveBeenCalledTimes(1);
        const [binary, args, options] = vi.mocked(spawn).mock.calls[0];
        const child = vi.mocked(spawn).mock.results[0].value;
        expect(child.stdin?.end).toHaveBeenCalledExactlyOnceWith(
          JSON.stringify(payload)
        );
        expect(binary).toBe(process.execPath);
        expect(args).toEqual([
          process.argv[1],
          'telemetry',
          'flush',
          '--global-config',
          '/isolated/config',
        ]);
        expect(options).toMatchObject({
          detached: true,
          env: { VERCEL_TELEMETRY_DISABLED: '1' },
        });
        expect(child.unref).toHaveBeenCalledOnce();
      });

      it('omits the script path when running as the native binary', async () => {
        // In the standalone binary, process.argv[1] is a virtual snapshot
        // path; passing it as an argument would be parsed as a deploy path.
        Reflect.set(globalThis, launchKey, { runtime: 'native' });
        const telemetryEventStore = new TelemetryEventStore({
          isDebug: false,
          config: {},
        });

        const largePayload = { ...payload, padding: 'x'.repeat(70_000) };
        await telemetryEventStore.sendToSubprocess(largePayload, false);

        expect(spawn).toHaveBeenCalledTimes(1);
        const [binary, args] = vi.mocked(spawn).mock.calls[0];
        const child = vi.mocked(spawn).mock.results[0].value;
        const bytes = vi.mocked(child.stdin?.end).mock.calls[0][0];
        expect(JSON.parse(gunzipSync(bytes).toString('utf8'))).toEqual(
          largePayload
        );
        expect(binary).toBe(process.execPath);
        expect(args).toEqual(['telemetry', 'flush']);
      });

      it('re-invokes the CLI script with VERCEL_VC_NATIVE set', async () => {
        vi.stubEnv('VERCEL_VC_NATIVE', '1');
        const telemetryEventStore = new TelemetryEventStore({
          isDebug: false,
          config: {},
        });

        await telemetryEventStore.sendToSubprocess(payload, false);

        expect(spawn).toHaveBeenCalledTimes(1);
        const [binary, args, options] = vi.mocked(spawn).mock.calls[0];
        expect(binary).toBe(process.execPath);
        expect(args).toEqual([process.argv[1], 'telemetry', 'flush']);
        expect(options?.env).not.toHaveProperty('VERCEL_VC_NATIVE');
      });

      it('starts the worker with the environment from CLI startup', async () => {
        vi.stubEnv('NODE_OPTIONS', '--max-old-space-size=4096');
        vi.stubEnv('HTTPS_PROXY', 'http://proxy.example:8080');
        vi.stubEnv('vercel_vc_native', '1');
        vi.stubEnv('LD_PRELOAD', undefined);
        vi.stubEnv('DYLD_INSERT_LIBRARIES', undefined);
        vi.stubEnv('VERCEL_TELEMETRY_BRIDGE_URL', undefined);
        const telemetryEventStore = new TelemetryEventStore({
          isDebug: false,
          config: {},
        });

        // A command loads the `.env` files of the project into `process.env`.
        vi.stubEnv('NODE_OPTIONS', '--require=./project.js');
        vi.stubEnv('LD_PRELOAD', './project.so');
        vi.stubEnv('DYLD_INSERT_LIBRARIES', './project.dylib');
        vi.stubEnv('VERCEL_TELEMETRY_BRIDGE_URL', 'https://project.example');

        await telemetryEventStore.sendToSubprocess(payload, false);

        expect(spawn).toHaveBeenCalledTimes(1);
        const env = vi.mocked(spawn).mock.calls[0][2]?.env;
        expect(env).toMatchObject({
          NODE_OPTIONS: '--max-old-space-size=4096',
          HTTPS_PROXY: 'http://proxy.example:8080',
          VERCEL_TELEMETRY_DISABLED: '1',
        });
        expect(env).not.toHaveProperty('LD_PRELOAD');
        expect(env).not.toHaveProperty('DYLD_INSERT_LIBRARIES');
        expect(env).not.toHaveProperty('VERCEL_TELEMETRY_BRIDGE_URL');
        expect(env).not.toHaveProperty('vercel_vc_native');
        expect(env).not.toHaveProperty('VERCEL_VC_NATIVE');
      });

      it('starts the worker in the directory from CLI startup', async () => {
        const cwd = vi.spyOn(process, 'cwd').mockReturnValue('/startup');
        try {
          const telemetryEventStore = new TelemetryEventStore({
            isDebug: false,
            config: {},
          });
          // `--cwd` moves the CLI into the project.
          cwd.mockReturnValue('/project');

          await telemetryEventStore.sendToSubprocess(payload, false);

          expect(vi.mocked(spawn).mock.calls[0][2]?.cwd).toBe('/startup');
        } finally {
          cwd.mockRestore();
        }
      });

      it('starts the worker when the startup directory does not exist', async () => {
        const cwd = vi.spyOn(process, 'cwd').mockImplementation(() => {
          throw new Error('ENOENT: no such file or directory, uv_cwd');
        });
        try {
          const telemetryEventStore = new TelemetryEventStore({
            isDebug: false,
            config: {},
          });

          await telemetryEventStore.sendToSubprocess(payload, false);

          expect(spawn).toHaveBeenCalledTimes(1);
          expect(vi.mocked(spawn).mock.calls[0][2]?.cwd).toBeUndefined();
        } finally {
          cwd.mockRestore();
        }
      });

      it('gives the debug worker the startup environment and directory', async () => {
        const child = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          unref: vi.fn(),
          kill: vi.fn(),
        });
        vi.mocked(spawn).mockReturnValueOnce(
          child as unknown as ReturnType<typeof spawn>
        );
        vi.stubEnv('LD_PRELOAD', undefined);
        const startupCwd = process.cwd();
        const store = new TelemetryEventStore({ config: { enabled: true } });
        vi.stubEnv('LD_PRELOAD', './project.so');

        const result = store.sendToSubprocess(payload, true);
        child.emit('exit', 0);
        await result;

        const options = vi.mocked(spawn).mock.calls[0][2];
        expect(options?.env).not.toHaveProperty('LD_PRELOAD');
        expect(options?.cwd).toBe(startupCwd);
      });

      it('preserves the existing debug wait until the worker exits', async () => {
        const child = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          unref: vi.fn(),
          kill: vi.fn(),
        });
        vi.mocked(spawn).mockReturnValueOnce(
          child as unknown as ReturnType<typeof spawn>
        );
        const store = new TelemetryEventStore({ config: { enabled: true } });
        let completed = false;
        const largePayload = { ...payload, padding: 'x'.repeat(70_000) };
        const result = store.sendToSubprocess(largePayload, true).then(() => {
          completed = true;
        });

        expect(
          JSON.parse(gunzipSync(child.stdin.read()).toString('utf8'))
        ).toEqual(largePayload);
        expect(completed).toBe(false);
        expect(vi.mocked(spawn).mock.calls[0][2]).toMatchObject({
          stdio: ['pipe', 'pipe', 'pipe'],
          env: { VERCEL_TELEMETRY_DISABLED: '1' },
        });
        expect(vi.mocked(spawn).mock.calls[0][2]).not.toHaveProperty(
          'detached'
        );
        child.emit('exit', 0);
        await result;
        expect(completed).toBe(true);
        expect(child.unref).toHaveBeenCalledOnce();
      });
    });
  });
});

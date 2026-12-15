import path from 'node:path';
import * as config from '@vercel/cli-config';
import { parseArguments } from '../../util/get-args';

const INVOCATION_CWD = Symbol.for('vercel.cli.invocation-cwd');
const startupCwd = process.cwd();

// A build worker's request cwd, else the directory before --cwd changes it.
export function getInvocationCwd(): string {
  const cwd: unknown = Reflect.get(globalThis, INVOCATION_CWD);
  return typeof cwd === 'string' ? cwd : startupCwd;
}

export default function getGlobalPathConfig(
  argvSlice: string[] = process.argv.slice(2),
  cwd: string = getInvocationCwd()
): string {
  const args = parseArguments(argvSlice, {}, { permissive: true });
  const confFlag = args.flags['--global-config'];
  if (confFlag) {
    return path.resolve(cwd, confFlag);
  } else {
    return config.getGlobalPathConfig();
  }
}

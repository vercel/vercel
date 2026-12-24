import { esbuild, tsc } from '../../utils/build.mjs';

await Promise.all([tsc(), esbuild()]);

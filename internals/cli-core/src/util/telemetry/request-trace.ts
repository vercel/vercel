import type { Span } from '@vercel/build-utils';

export function traceCurl(root?: Span) {
  const span = root?.child('vc.cli.curl');
  let finished = false;
  return (code: number | null) => {
    if (finished) return;
    finished = true;
    if (code !== 0) span?.setAttributes({ error: 'true' });
    span?.stop();
  };
}

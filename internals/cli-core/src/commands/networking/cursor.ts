export interface ListCursor {
  scope: string;
  createdAt: number;
  endpointId: string;
}

export function encodeCursor(cursor: ListCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

export function decodeCursor(value: string): ListCursor | undefined {
  try {
    const decoded: unknown = JSON.parse(
      Buffer.from(value, 'base64url').toString('utf8')
    );

    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      !('scope' in decoded) ||
      typeof decoded.scope !== 'string' ||
      !('createdAt' in decoded) ||
      typeof decoded.createdAt !== 'number' ||
      !Number.isFinite(decoded.createdAt) ||
      !('endpointId' in decoded) ||
      typeof decoded.endpointId !== 'string' ||
      !decoded.endpointId
    ) {
      return undefined;
    }

    return {
      scope: decoded.scope,
      createdAt: decoded.createdAt,
      endpointId: decoded.endpointId,
    };
  } catch {
    return undefined;
  }
}

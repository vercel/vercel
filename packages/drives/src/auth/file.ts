import {
  getGlobalPathConfig,
  readAuthConfig,
  writeAuthConfig,
} from '@vercel/cli-config';
import { z } from 'zod';

const ZodDate = z.number().transform(seconds => new Date(seconds * 1000));

const AuthFile = z.object({
  token: z.string().min(1).optional(),
  refreshToken: z.string().min(1).optional(),
  expiresAt: ZodDate.optional(),
});

type AuthFile = z.infer<typeof AuthFile>;

const getAuthConfigDirectory = (): string =>
  process.env.VERCEL_AUTH_CONFIG_DIR || getGlobalPathConfig();

export const getAuth = () => {
  try {
    return AuthFile.parse(readAuthConfig(getAuthConfigDirectory()));
  } catch {
    return null;
  }
};

export function updateAuthConfig(config: AuthFile): void {
  writeAuthConfig(getAuthConfigDirectory(), {
    token: config.token,
    expiresAt:
      config.expiresAt && Math.round(config.expiresAt.getTime() / 1000),
    refreshToken: config.refreshToken,
  });
}

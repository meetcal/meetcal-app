import type { AuthConfig } from 'convex/server';

export default {
  providers: [
    {
      type: 'customJwt',
      issuer: process.env.CLERK_ISSUER!,
      jwks: process.env.CLERK_JWKS_URL!,
      algorithm: 'RS256',
    },
    {
      type: 'customJwt',
      issuer: process.env.CONVEX_SITE_URL!,
      jwks: `${process.env.CONVEX_SITE_URL}/.well-known/jwks.json`,
      algorithm: 'ES256',
      applicationID: 'meetcal',
    },
  ],
} satisfies AuthConfig;

export const SITE = 'https://example.convex.site';

const CLERK_ISSUER = 'https://clerk.example.com';

export const clerk = (subject: string) => ({ subject, issuer: CLERK_ISSUER, tokenIdentifier: `${CLERK_ISSUER}|${subject}` });

export const meetcal = (subject: string, tid = 't1') => ({ subject, issuer: SITE, tid, tokenIdentifier: `${SITE}|${subject}` });

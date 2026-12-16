export const clerkSession = (subject: string) => ({
  subject,
  issuer: 'https://clerk.example.com',
  tokenIdentifier: `clerk|${subject}`,
  sid: `sess_${subject}`,
});

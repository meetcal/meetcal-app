const CHALLENGE_PAGES: readonly { name: string; page: RegExp }[] = [
  { name: 'Cloudflare', page: /<title>\s*Just a moment/i },
  { name: 'Imunify360', page: /<title>\s*One moment, please/i },
  { name: 'SiteGround', page: /\/\.well-known\/sgcaptcha\//i },
];

export function botChallengeOf(html: string): string | null {
  return CHALLENGE_PAGES.find(({ page }) => page.test(html))?.name ?? null;
}

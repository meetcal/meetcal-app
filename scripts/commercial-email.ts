import { readFileSync } from 'node:fs';

import { FOOTER_REASONS, isFooterReason, withFooter } from './commercial-email/footer';

const [reason] = process.argv.slice(2);
if (!isFooterReason(reason)) {
  console.error(`Usage: bun scripts/commercial-email.ts <${Object.keys(FOOTER_REASONS).join('|')}> < email.html > email-with-footer.html`);
  process.exit(1);
}
process.stdout.write(withFooter(readFileSync(process.stdin.fd, 'utf8'), reason));

import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import { registerMcp } from './mcpHttp';
import { attempting, computing, runHandler } from './lib/effects';
import { isRecord } from './lib/json';
import { httpRouter } from 'convex/server';
import { internal } from './_generated/api';
import { httpAction, type ActionCtx } from './_generated/server';
import { jwks } from './apiTokens';
import { revenuecatWebhook } from './entitlements';
import { reviewDecisionHttp, reviewPageHttp } from './schedulePublications';
import { UNREADABLE_SECRET, verifyWebhook } from './lib/webhookSignature';

const http = httpRouter();
registerMcp(http);

const deleteClerkUser = Effect.fnUntraced(function* (ctx: Pick<ActionCtx, 'runMutation'>, request: Request) {
  const secret = process.env.CLERK_WEBHOOK_SECRET;
  if (!secret) {
    console.error('clerk webhook: CLERK_WEBHOOK_SECRET is not set');
    return new Response('webhook not configured', { status: 500 });
  }
  const body = yield* attempting(() => request.text());
  const signed = { id: request.headers.get('svix-id'), timestamp: request.headers.get('svix-timestamp'), signature: request.headers.get('svix-signature') };
  const verdict = yield* attempting(() => verifyWebhook(secret, signed, body, Date.now()));
  if (!verdict.ok) {
    if (verdict.reason === UNREADABLE_SECRET) {
      console.error('clerk webhook: CLERK_WEBHOOK_SECRET is not a valid whsec_ secret');
      return new Response('webhook not configured', { status: 500 });
    }
    return new Response(verdict.reason, { status: 400 });
  }
  const parsed = yield* Effect.option(computing((): unknown => JSON.parse(body)));
  if (Option.isNone(parsed)) return new Response('body is not JSON', { status: 400 });
  const event = parsed.value;
  if (!isRecord(event) || event.type !== 'user.deleted') return new Response(null, { status: 204 });
  const userId = isRecord(event.data) ? event.data.id : undefined;
  if (typeof userId !== 'string' || userId.trim() === '') return new Response('user.deleted without a user id', { status: 400 });
  yield* attempting(() => ctx.runMutation(internal.users.deleteUserData, { userId }));
  return new Response(null, { status: 204 });
});

export const clerkWebhook = httpAction((ctx, request) => runHandler(deleteClerkUser(ctx, request)));

http.route({ path: '/clerk/webhook', method: 'POST', handler: clerkWebhook });
http.route({ path: '/revenuecat/webhook', method: 'POST', handler: revenuecatWebhook });
http.route({ path: '/.well-known/jwks.json', method: 'GET', handler: jwks });
http.route({ path: '/schedule-builder/review', method: 'GET', handler: reviewPageHttp });
http.route({ path: '/schedule-builder/review', method: 'POST', handler: reviewDecisionHttp });

export default http;

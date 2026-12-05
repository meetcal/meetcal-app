const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
const { kty, crv, x, y, d } = jwk;
console.log(JSON.stringify({ kty, crv, x, y, d, kid: crypto.randomUUID() }));

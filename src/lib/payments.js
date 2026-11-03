import { HttpError } from './http.js';

const LS_API = 'https://api.lemonsqueezy.com/v1';

export function availablePacks(env) {
  const packs = {};
  if (env.LS_VARIANT_SINGLE) packs.single = { variantId: String(env.LS_VARIANT_SINGLE), credits: 1 };
  if (env.LS_VARIANT_PACK3) packs.pack3 = { variantId: String(env.LS_VARIANT_PACK3), credits: 3 };
  return packs;
}

export function creditsForVariant(env, variantId) {
  const match = Object.values(availablePacks(env)).find((pack) => pack.variantId === String(variantId));
  return match ? match.credits : 0;
}

export async function createCheckout(env, user, packName, origin) {
  const pack = availablePacks(env)[packName];
  if (!pack) throw new HttpError(400, 'bad_pack', 'That option is not available.');

  const response = await fetch(`${LS_API}/checkouts`, {
    method: 'POST',
    headers: {
      accept: 'application/vnd.api+json',
      'content-type': 'application/vnd.api+json',
      authorization: `Bearer ${env.LS_API_KEY}`
    },
    body: JSON.stringify({
      data: {
        type: 'checkouts',
        attributes: {
          checkout_data: {
            email: user.email || undefined,
            custom: { user_id: user.id }
          },
          product_options: {
            redirect_url: `${origin}/app.html?paid=1`
          }
        },
        relationships: {
          store: { data: { type: 'stores', id: String(env.LS_STORE_ID) } },
          variant: { data: { type: 'variants', id: pack.variantId } }
        }
      }
    })
  });
  if (!response.ok) {
    console.error('Checkout creation failed', response.status, await response.text().catch(() => ''));
    throw new HttpError(502, 'checkout_failed', 'Could not open the payment page. Try again in a moment.');
  }
  const data = await response.json();
  const url = data?.data?.attributes?.url;
  if (!url) throw new HttpError(502, 'checkout_failed', 'Could not open the payment page. Try again in a moment.');
  return url;
}

function toHex(buffer) {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifySignature(rawBody, signature, secret) {
  if (!signature || !secret) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const digest = toHex(await crypto.subtle.sign('HMAC', key, rawBody));
  return timingSafeEqual(digest, signature.trim().toLowerCase());
}

// Turns a Lemon Squeezy webhook payload into what the database needs, or null to ignore it.
export function parseOrderEvent(env, payload) {
  const eventName = payload?.meta?.event_name;
  const order = payload?.data;
  if (!order || order.type !== 'orders') return null;
  const attributes = order.attributes || {};
  if (attributes.test_mode && env.LS_ALLOW_TEST_MODE !== 'true') return null;

  if (eventName === 'order_refunded') {
    return { type: 'refund', orderId: String(order.id) };
  }
  if (eventName !== 'order_created' || attributes.status !== 'paid') return null;

  const userId = payload?.meta?.custom_data?.user_id;
  const item = attributes.first_order_item || {};
  const perUnit = creditsForVariant(env, item.variant_id);
  const quantity = Math.max(1, Number(item.quantity) || 1);
  if (!userId || !perUnit) return null;

  return {
    type: 'purchase',
    orderId: String(order.id),
    userId: String(userId),
    credits: perUnit * quantity,
    amountCents: Number(attributes.total) || 0,
    currency: attributes.currency || ''
  };
}

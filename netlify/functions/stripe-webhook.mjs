// Netlify Function: receives Stripe's "checkout.session.completed" event,
// checks it really came from Stripe, then passes the order to the Google Apps Script
// (Orders sheet + emails) running on onlygodldn@gmail.com.
//
// Environment variables (set in Netlify, never in code):
//   STRIPE_SECRET_KEY      - already set, used to read the order's line items
//   STRIPE_WEBHOOK_SECRET  - "whsec_..." from the Stripe webhook endpoint
//   ORDERS_WEBHOOK_URL     - the Apps Script web app URL
//   ORDERS_SECRET          - shared phrase, same value as the Apps Script property

import crypto from 'node:crypto';

const TOLERANCE_SECONDS = 300;

function verifyStripeSignature(payload, header, secret) {
  if (!header || !secret) return false;
  const t = (header.split(',').find((p) => p.startsWith('t=')) || '').slice(2);
  const v1s = header.split(',').filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
  if (!t || v1s.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > TOLERANCE_SECONDS) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${payload}`, 'utf8').digest('hex');
  const exp = Buffer.from(expected, 'hex');
  return v1s.some((sig) => {
    const got = Buffer.from(sig, 'hex');
    return got.length === exp.length && crypto.timingSafeEqual(got, exp);
  });
}

const reply = (status, text) => new Response(text, { status });

export default async (req) => {
  if (req.method !== 'POST') return reply(405, 'Method not allowed');

  const payload = await req.text();
  if (!verifyStripeSignature(payload, req.headers.get('stripe-signature'), process.env.STRIPE_WEBHOOK_SECRET)) {
    return reply(400, 'Invalid signature');
  }

  let event;
  try { event = JSON.parse(payload); } catch { return reply(400, 'Invalid JSON'); }
  if (event.type !== 'checkout.session.completed') return reply(200, 'Ignored');

  const s = event.data.object;
  if (s.payment_status !== 'paid') return reply(200, 'Not paid yet');

  // Line items (names already include colour and size, e.g. "Repent Tee – Black – Size M")
  let items = [];
  try {
    const r = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(s.id)}/line_items?limit=100`, {
      headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}` },
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j && j.error && j.error.message);
    items = j.data.map((li) => ({ name: li.description, qty: li.quantity, amount: li.amount_total }));
  } catch (e) {
    console.error('Could not load line items', e && e.message);
    return reply(500, 'Line items unavailable'); // Stripe will retry
  }

  const ship = (s.collected_information && s.collected_information.shipping_details) || s.shipping_details || {};
  const addr = ship.address || (s.customer_details && s.customer_details.address) || {};
  const cd = s.customer_details || {};

  const order = {
    secret: process.env.ORDERS_SECRET,
    sessionId: s.id,
    paymentIntent: s.payment_intent || '',
    livemode: !!s.livemode,
    created: s.created,
    name: ship.name || cd.name || '',
    email: cd.email || '',
    phone: cd.phone || '',
    address: {
      line1: addr.line1 || '', line2: addr.line2 || '', city: addr.city || '',
      postcode: addr.postal_code || '', country: addr.country || '',
    },
    items,
    total: s.amount_total,
    currency: s.currency,
  };

  try {
    const r = await fetch(process.env.ORDERS_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(order),
      redirect: 'follow',
    });
    const text = await r.text();
    let j = {};
    try { j = JSON.parse(text); } catch { /* Apps Script sometimes returns HTML on errors */ }
    if (!r.ok || !j.ok) {
      console.error('Orders script error', r.status, text.slice(0, 300));
      return reply(500, 'Orders script failed'); // Stripe will retry; the script ignores duplicates
    }
    return reply(200, `Logged ${j.ref || ''}`);
  } catch (e) {
    console.error('Orders script unreachable', e && e.message);
    return reply(500, 'Orders script unreachable');
  }
};

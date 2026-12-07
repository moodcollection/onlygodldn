// Netlify Function: creates a Stripe Checkout session for the Only God basket.
// The Stripe secret key is read from the STRIPE_SECRET_KEY environment variable set in Netlify.
// Prices live here on the server, so they can't be changed from the browser.

const CATALOG = {
  "d0-s0": {
    "title": "Repent Tee",
    "price": 3500,
    "colours": [
      "Black",
      "Pink"
    ]
  },
  "d0-s1": {
    "title": "Repent Hoodie",
    "price": 5000,
    "colours": [
      "Black",
      "Brown (cream print)",
      "Pink (black print)",
      "Pink (white print)",
      "White"
    ]
  },
  "d0-s2": {
    "title": "Repent Sweatshirt",
    "price": 4000,
    "colours": [
      "Black",
      "Brown (cream print)",
      "Pink (black print)",
      "Pink (white print)",
      "White"
    ]
  },
  "d1-s0": {
    "title": "Whole World Tee",
    "price": 3500,
    "colours": [
      "White",
      "Beige"
    ]
  },
  "d1-s1": {
    "title": "Whole World Hoodie",
    "price": 5000,
    "colours": [
      "Brown",
      "White"
    ]
  },
  "d1-s2": {
    "title": "Whole World Sweatshirt",
    "price": 4000,
    "colours": [
      "Brown",
      "White"
    ]
  }
};
const SIZES = ["S", "M", "L", "XL", "2XL"];
const MAX_QTY = 10;

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
});

export default async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' });

  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return json(500, { error: 'Payments are not set up yet. Please try again soon.' });

  let items;
  try { ({ items } = await req.json()); } catch { return json(400, { error: 'Invalid basket.' }); }
  if (!Array.isArray(items) || items.length === 0 || items.length > 30) return json(400, { error: 'Your basket is empty.' });

  const params = new URLSearchParams();
  const summary = [];
  let n = 0;
  for (const it of items) {
    const p = CATALOG[it && it.p];
    const colour = p && p.colours[it.c];
    const size = it && it.z;
    const qty = Math.floor(Number(it && it.q));
    if (!p || colour === undefined || !SIZES.includes(size) || !(qty >= 1 && qty <= MAX_QTY)) {
      return json(400, { error: 'Something in your basket is no longer available. Please remove it and try again.' });
    }
    const name = `${p.title} – ${colour} – Size ${size}`;
    params.append(`line_items[${n}][price_data][currency]`, 'gbp');
    params.append(`line_items[${n}][price_data][unit_amount]`, String(p.price));
    params.append(`line_items[${n}][price_data][product_data][name]`, name);
    params.append(`line_items[${n}][quantity]`, String(qty));
    summary.push(`${qty} x ${name}`);
    n++;
  }

  const origin = new URL(req.url).origin;
  params.append('mode', 'payment');
  params.append('success_url', `${origin}/?order=success`);
  params.append('cancel_url', `${origin}/#shop`);
  params.append('shipping_address_collection[allowed_countries][0]', 'GB');
  params.append('phone_number_collection[enabled]', 'true');
  params.append('metadata[order]', summary.join('; ').slice(0, 490));

  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
  });
  const data = await res.json();
  if (!res.ok || !data.url) {
    console.error('Stripe error', res.status, data && data.error && data.error.message);
    return json(502, { error: 'Checkout is unavailable right now. Please try again in a moment.' });
  }
  return json(200, { url: data.url });
};

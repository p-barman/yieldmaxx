import { request } from './http.js';

/** Client for the documented Surplus Intelligence seller and market endpoints. */
export class SurplusClient {
  /** @param {{apiUrl: string, sellerKey?: string|null, fetchImpl?: typeof fetch}} opts */
  constructor({ apiUrl, sellerKey = null, fetchImpl = fetch }) {
    this.apiUrl = apiUrl;
    this.sellerKey = sellerKey;
    this.fetchImpl = fetchImpl;
  }

  #auth() {
    if (!this.sellerKey) throw new Error('SURPLUS_SELLER_KEY is not set');
    return { authorization: `Bearer ${this.sellerKey}` };
  }

  /** Every offer on the account, following pagination. Also returns the seller fee the list reports. */
  async listOffers() {
    const items = [];
    let token = null;
    let feeBps = 0;
    for (let page = 0; page < 500; page += 1) {
      const qs = new URLSearchParams({ max_items: '100', ...(token ? { next_token: token } : {}) });
      const data = await request(`${this.apiUrl}/v1/seller/offers?${qs}`, { headers: this.#auth(), fetchImpl: this.fetchImpl, label: 'list offers' });
      items.push(...(data.items ?? []));
      if (typeof data.seller_platform_fee_bps === 'number') feeBps = data.seller_platform_fee_bps;
      token = data.next_token ?? null;
      if (!token) break;
    }
    return { offers: items, feeBps };
  }

  getOffer(id) {
    return request(`${this.apiUrl}/v1/seller/offers/${encodeURIComponent(id)}`, { headers: this.#auth(), fetchImpl: this.fetchImpl, label: 'get offer' });
  }

  patchOffer(id, body) {
    return request(`${this.apiUrl}/v1/seller/offers/${encodeURIComponent(id)}`, { method: 'PATCH', headers: this.#auth(), body, fetchImpl: this.fetchImpl, label: 'update offer', retries: 2 });
  }

  /** Public order book for one model. No key is sent. */
  orderBook(model) {
    return request(`${this.apiUrl}/api/markets/${encodeURIComponent(model)}`, { fetchImpl: this.fetchImpl, label: `order book ${model}` });
  }
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The API's offer row, narrowed to what the rules read. Money in USD, discounts in percent. */
export function normalizeOffer(o) {
  const hint = typeof o.api_key_hint === 'string' ? o.api_key_hint : '';
  return {
    id: o.offer_id,
    model: o.model,
    provider: (o.provider ?? 'unknown').toLowerCase(),
    baseUrl: o.base_url ?? null,
    status: o.status,
    healthy: o.healthy !== false,
    discountPct: num(o.signed_discount_pct) ?? num(o.discount_pct),
    pricingMode: o.pricing_mode ?? null,
    costMultiplier: num(o.cost_multiplier),
    priceInputPer1m: num(o.price_input_per_1m),
    priceOutputPer1m: num(o.price_output_per_1m),
    requests24h: num(o.requests_24h) ?? 0,
    requests7d: num(o.requests_7d) ?? 0,
    earned7dUsd: Number(o.earned_7d_usdc ?? 0) / 1e6 || 0,
    updatedAt: num(o.updated_at),
    keyHint: hint.slice(-4) || null,
    bestDiscountPct: num(o.best_discount_pct),
  };
}

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSelectReturn = vi.fn();

vi.mock('@/lib/db', () => ({
  db: {
    select: vi.fn(() => {
      const chain: any = {};
      chain.from = vi.fn().mockReturnValue(chain);
      chain.where = vi.fn().mockReturnValue(chain);
      chain.leftJoin = vi.fn().mockReturnValue(chain);
      chain.limit = vi.fn().mockReturnValue(chain);
      chain.orderBy = vi.fn().mockReturnValue(chain);
      chain.then = (resolve: any) => resolve(mockSelectReturn());
      chain.catch = () => chain;
      return chain;
    }),
    insert: vi.fn(() => {
      const chain: any = {};
      chain.values = vi.fn().mockReturnValue(chain);
      chain.then = (resolve: any) => resolve([{ insertId: 1 }]);
      chain.catch = () => chain;
      return chain;
    }),
    update: vi.fn(() => {
      const chain: any = {};
      chain.set = vi.fn().mockReturnValue(chain);
      chain.where = vi.fn().mockReturnValue(chain);
      chain.then = (resolve: any) => resolve(undefined);
      chain.catch = () => chain;
      return chain;
    }),
    delete: vi.fn(() => {
      const chain: any = {};
      chain.where = vi.fn().mockReturnValue(chain);
      chain.then = (resolve: any) => resolve(undefined);
      chain.catch = () => chain;
      return chain;
    }),
  },
}));

vi.mock('@/lib/api-auth', () => ({
  getApiUser: vi.fn(() =>
    Promise.resolve({ id: 2, name: 'John', email: 'john@example.com', role: 'customer', phone: null })
  ),
}));

vi.mock('@/lib/auth', () => ({
  auth: vi.fn(() =>
    Promise.resolve({
      user: { id: '2', name: 'John', email: 'john@example.com', role: 'customer' },
    })
  ),
}));

import { GET, POST } from '@/app/api/cart/route';
import { PUT } from '@/app/api/cart/[id]/route';
import { db } from '@/lib/db';

function makeRequest(url: string, init?: RequestInit) {
  return new Request(url, init);
}

describe('Cart API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSelectReturn.mockReturnValue([]);
  });

  describe('GET /api/cart', () => {
    it('returns cart items', async () => {
      mockSelectReturn.mockReturnValue([
        {
          cart_items: { id: 1, userId: 2, productId: 1, quantity: 2 },
          products: { id: 1, name: 'Test', price: '100000' },
          product_variants: { id: 7, size: 'M', color: 'Hitam' },
        },
      ]);

      const response = await GET(makeRequest('http://localhost/api/cart'));
      const json = await response.json();

      expect(response.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.data).toHaveLength(1);
      expect(json.data[0].variant).toMatchObject({ id: 7, size: 'M' });
    });

    it('returns 401 when not authenticated', async () => {
      const { getApiUser } = await import('@/lib/api-auth');
      (getApiUser as any).mockResolvedValueOnce(null);

      const response = await GET(makeRequest('http://localhost/api/cart'));
      expect(response.status).toBe(401);
    });
  });

  describe('POST /api/cart', () => {
    it('adds item to cart', async () => {
      // Product exists & active
      mockSelectReturn
        .mockReturnValueOnce([{ id: 1, name: 'Test', stock: 10, price: '100000', isActive: true }])
        .mockReturnValueOnce([]) // no active variants
        .mockReturnValueOnce([]); // no existing cart item

      const response = await POST(
        makeRequest('http://localhost/api/cart', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ productId: 1, quantity: 1 }),
        })
      );
      const json = await response.json();

      expect(response.status).toBe(201);
      expect(json.success).toBe(true);
    });

    it('returns 404 for non-existent product', async () => {
      mockSelectReturn.mockReturnValueOnce([]); // product not found

      const response = await POST(
        makeRequest('http://localhost/api/cart', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ productId: 999, quantity: 1 }),
        })
      );
      expect(response.status).toBe(404);
    });

    it('returns 400 for insufficient stock', async () => {
      mockSelectReturn
        .mockReturnValueOnce([{ id: 1, name: 'Test', stock: 2, price: '100000', isActive: true }])
        .mockReturnValueOnce([]) // no active variants
        .mockReturnValueOnce([]); // no existing

      const response = await POST(
        makeRequest('http://localhost/api/cart', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ productId: 1, quantity: 5 }),
        })
      );
      expect(response.status).toBe(400);
    });

    const add = (body: unknown) => POST(makeRequest('http://localhost/api/cart', {
      method: 'POST', body: JSON.stringify(body),
    }));
    const product = { id: 1, stock: 10, isActive: true };

    it('answers variant_required when the product has active variants', async () => {
      mockSelectReturn.mockReturnValueOnce([product]).mockReturnValueOnce([{ id: 7 }]);
      const response = await add({ productId: 1 });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ success: false, code: 'variant_required' });
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('adds a variant using the variant stock', async () => {
      const variant = { id: 7, productId: 1, isActive: true, stock: 2 };
      mockSelectReturn.mockReturnValueOnce([product]).mockReturnValueOnce([variant]).mockReturnValueOnce([]);
      expect((await add({ productId: 1, variantId: 7, quantity: 2 })).status).toBe(201);

      mockSelectReturn.mockReturnValueOnce([product]).mockReturnValueOnce([variant])
        .mockReturnValueOnce([{ id: 1, quantity: 2 }]);
      const more = await add({ productId: 1, variantId: 7, quantity: 1 });
      expect(more.status).toBe(400);
      expect(await more.json()).toMatchObject({ code: 'insufficient_stock' });
    });

    it.each([
      ['inactive', { id: 7, productId: 1, isActive: false, stock: 2 }],
      ['another product', { id: 7, productId: 2, isActive: true, stock: 2 }],
    ])('rejects a variant: %s', async (_name, variant) => {
      mockSelectReturn.mockReturnValueOnce([product]).mockReturnValueOnce([variant]);
      const response = await add({ productId: 1, variantId: 7 });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'variant_unavailable' });
    });
  });

  describe('PUT /api/cart/[id]', () => {
    const put = (quantity: unknown) => PUT(
      makeRequest('http://localhost/api/cart/1', { method: 'PUT', body: JSON.stringify({ quantity }) }),
      { params: Promise.resolve({ id: '1' }) },
    );
    const row = { cart_items: { id: 1 }, products: { isActive: true, stock: 9 }, product_variants: { isActive: true, stock: 2 } };

    it.each([1.5, '2', null, undefined])('rejects quantity %s', async quantity => {
      const response = await put(quantity);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'invalid_quantity' });
    });

    it('checks the variant stock', async () => {
      mockSelectReturn.mockReturnValue([row]);
      expect((await put(2)).status).toBe(200);
      const response = await put(3);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'insufficient_stock' });
      expect(db.update).toHaveBeenCalledOnce();
    });

    it('removes the item at zero and hides items of other users', async () => {
      mockSelectReturn.mockReturnValueOnce([row]);
      expect((await put(0)).status).toBe(200);
      expect(db.delete).toHaveBeenCalledOnce();
      expect((await put(1)).status).toBe(404);
    });
  });
});

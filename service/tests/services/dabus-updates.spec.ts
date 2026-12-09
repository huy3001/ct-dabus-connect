import { DabusJobsClient } from '../../src/clients/dabus';

describe('Dabus generated update client', () => {
  it.each([
    [
      'Attribute',
      'material',
      { code: 'material', type: 'text', label: 'Material', options: [] },
      '/attribute/material',
    ],
    [
      'Inventory Source',
      'warehouse',
      { code: 'warehouse', enabled: true },
      '/inventory-source/warehouse',
    ],
    [
      'Inventory Item',
      'sku/1',
      { sku: 'sku/1', source_code: 'warehouse', quantity: 3 },
      '/inventory-source/warehouse/item/sku%2F1',
    ],
  ] as const)(
    'uses the generated %s update operation',
    async (endpoint, identifier, body, path) => {
      const fetcher = jest
        .fn()
        .mockResolvedValue(new Response('{}', { status: 200 }));
      const client = new DabusJobsClient(
        {
          baseUrl: 'https://dabus.example',
          authUrl: 'local-bypass',
          clientId: 'id',
          clientSecret: 'secret',
        },
        fetcher
      );
      await client.updateEntity(endpoint, identifier, body, {});
      expect(fetcher).toHaveBeenCalledWith(
        `https://dabus.example${path}`,
        expect.objectContaining({ method: 'PUT', body: JSON.stringify(body) })
      );
    }
  );
  it.each([
    ['Category', 'A/B', { code: 'cat', name: 'New' }, '/category/A%2FB'],
    ['Company', 'Old name', { name: 'New' }, '/company/Old%20name'],
    [
      'Customer',
      'old@example.com',
      { email: 'new@example.com', first_name: 'Jane', last_name: 'Doe' },
      '/customer/old%40example.com',
    ],
    [
      'Product',
      'A/B',
      { sku: 'new', name: 'Product', price: 2 },
      '/product/A%2FB',
    ],
  ] as const)(
    'uses the generated %s update operation',
    async (endpoint, identifier, body, path) => {
      const fetcher = jest
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ value: 'ok' }), { status: 200 })
        );
      const client = new DabusJobsClient(
        {
          baseUrl: 'https://dabus.example',
          authUrl: 'local-bypass',
          clientId: 'id',
          clientSecret: 'secret',
        },
        fetcher
      );
      const result = await client.updateEntity(endpoint, identifier, body, {
        foo: 'a b',
      });
      expect(result).toEqual({ status: 200, body: { value: 'ok' } });
      expect(fetcher).toHaveBeenCalledWith(
        `https://dabus.example${path}?foo=a%20b`,
        expect.objectContaining({ method: 'PUT', body: JSON.stringify(body) })
      );
    }
  );

  it('preserves upstream error status and JSON', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ message: 'Missing' }), { status: 404 })
      );
    const client = new DabusJobsClient(
      {
        baseUrl: 'https://dabus.example',
        authUrl: 'local-bypass',
        clientId: 'id',
        clientSecret: 'secret',
      },
      fetcher
    );
    expect(
      await client.updateEntity('Category', 'x', { code: 'x' }, {})
    ).toEqual({ status: 404, body: { message: 'Missing' } });
  });

  it('handles a successful empty 204 response', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const client = new DabusJobsClient(
      {
        baseUrl: 'https://dabus.example',
        authUrl: 'local-bypass',
        clientId: 'id',
        clientSecret: 'secret',
      },
      fetcher
    );
    expect(
      await client.updateEntity('Company', 'name', { name: 'name' }, {})
    ).toEqual({ status: 204, body: {} });
  });

  it('authenticates updates using the configured bearer token', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: 'token', expires_in: 300 }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    const client = new DabusJobsClient(
      {
        baseUrl: 'https://dabus.example',
        authUrl: 'https://auth.example/token',
        clientId: 'id',
        clientSecret: 'secret',
      },
      fetcher
    );
    await client.updateEntity('Company', 'name', { name: 'name' }, {});
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      'https://dabus.example/company/name',
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: 'Bearer token' }),
      })
    );
  });

  it.each([
    [
      'Order',
      {
        order_number: 'ORDER-1',
        order_origin: 'commercetools',
        status: 'processing',
        currency: 'USD',
        total: 100,
        contact_email: 'customer@example.com',
        customer: {
          identifier: 'cust-1',
          email: 'customer@example.com',
          first_name: 'Jane',
          last_name: 'Doe',
        },
      },
      '/order',
    ],
    [
      'Company',
      { name: 'Acme', email: 'contact@acme.com', country: 'US' },
      '/company',
    ],
    [
      'Customer',
      {
        identifier: 'cust-1',
        email: 'jane@example.com',
        first_name: 'Jane',
        last_name: 'Doe',
      },
      '/customer',
    ],
    ['Product', { sku: 'SKU-1', name: 'Sample', price: 99.95 }, '/product'],
  ] as const)(
    'uses the generated %s create operation',
    async (endpoint, body, path) => {
      const fetcher = jest
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ id: 'created' }), { status: 201 })
        );
      const client = new DabusJobsClient(
        {
          baseUrl: 'https://dabus.example',
          authUrl: 'local-bypass',
          clientId: 'id',
          clientSecret: 'secret',
        },
        fetcher
      );
      const result = await client.createEntity(endpoint, body, {});
      expect(result).toEqual({ status: 201, body: { id: 'created' } });
      expect(fetcher).toHaveBeenCalledWith(
        `https://dabus.example${path}`,
        expect.objectContaining({ method: 'POST' })
      );
      const requestBody = fetcher.mock.calls[0][1]?.body;
      expect(JSON.parse(requestBody as string)).toEqual(body);
    }
  );
});

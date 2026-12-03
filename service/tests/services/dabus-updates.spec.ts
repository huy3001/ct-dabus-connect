import { DabusJobsClient } from '../../src/clients/dabus';

describe('Dabus generated update client', () => {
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
});

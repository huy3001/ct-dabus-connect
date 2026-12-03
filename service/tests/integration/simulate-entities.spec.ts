import request from 'supertest';
import app from '../../src/app';
import { DabusJobsClient, getDabusClient } from '../../src/clients/dabus';

jest.mock('../../src/utils/config.utils');
jest.mock('../../src/clients/dabus', () => {
  const actual = jest.requireActual('../../src/clients/dabus');
  return { ...actual, getDabusClient: jest.fn() };
});

describe('entity simulation', () => {
  const updateEntity = jest.fn();
  const original = process.env.SKIP_MC_AUTH;
  beforeEach(() => {
    process.env.SKIP_MC_AUTH = 'true';
    updateEntity
      .mockReset()
      .mockResolvedValue({ status: 200, body: { success: true } });
    const client = new DabusJobsClient({
      baseUrl: 'https://dabus.example',
      authUrl: 'local-bypass',
      clientId: 'id',
      clientSecret: 'secret',
    });
    client.updateEntity = updateEntity;
    jest.mocked(getDabusClient).mockReturnValue(client);
  });
  afterAll(() => {
    if (original === undefined) delete process.env.SKIP_MC_AUTH;
    else process.env.SKIP_MC_AUTH = original;
  });

  it.each([
    ['Category', 'Name', 'old name', { code: 'cat', name: 'new name' }],
    ['Company', 'Name', 'old name', { name: 'new name' }],
    [
      'Customer',
      'Email',
      'old@example.com',
      { email: 'new@example.com', first_name: 'Jane', last_name: 'Doe' },
    ],
    [
      'Product',
      'SKU',
      'old-sku',
      { sku: 'new-sku', name: 'Product', price: 99.95 },
    ],
  ])(
    'forwards %s and query parameters',
    async (endpoint, command, identifier, body) => {
      const result = await request(app)
        .post('/service/api/dabus/simulate-webhook')
        .send({
          endpoint,
          command,
          identifier,
          body,
          queryParams: { locale: 'en' },
        });
      expect(result.status).toBe(200);
      expect(result.body).toEqual({
        status: 200,
        endpoint,
        identifier,
        outcome: 'updated',
        message: 'Dabus entity updated',
        updatedEntity: { success: true },
      });
      const field =
        endpoint === 'Product'
          ? 'sku'
          : endpoint === 'Customer'
            ? 'email'
            : 'name';
      expect(updateEntity).toHaveBeenCalledWith(endpoint, identifier, body, {
        locale: 'en',
      });
      expect(body).toHaveProperty(field);
    }
  );

  it('returns upstream failures and rejects invalid input', async () => {
    updateEntity.mockResolvedValueOnce({
      status: 404,
      body: { message: 'Not found' },
    });
    const body = {
      endpoint: 'Product',
      command: 'SKU',
      identifier: 'sku',
      body: { sku: 'sku', name: 'X', price: 1 },
    };
    const result = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send(body);
    expect(result.status).toBe(404);
    expect(result.body).toEqual({
      status: 404,
      endpoint: 'Product',
      identifier: 'sku',
      outcome: 'failed',
      message: 'Not found',
      updatedEntity: { message: 'Not found' },
    });
    const invalid = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({ ...body, body: { sku: 'sku' } });
    expect(invalid.status).toBe(400);
    expect(updateEntity).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Category', 'Name', 'name'],
    ['Company', 'Name', 'name'],
    ['Customer', 'Email', 'email'],
    ['Product', 'SKU', 'sku'],
  ])('defaults the %s body identifier', async (endpoint, command, field) => {
    const body = {
      code: 'cat',
      first_name: 'Jane',
      last_name: 'Doe',
      name: endpoint === 'Product' ? 'Product' : undefined,
      price: 1,
    };
    const result = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({
        endpoint,
        command,
        identifier: '  key  ',
        body,
        queryParams: {},
      });
    expect(result.status).toBe(200);
    expect(updateEntity).toHaveBeenCalledWith(
      endpoint,
      'key',
      expect.objectContaining({ [field]: 'key' }),
      {}
    );
  });

  it.each([400, 404, 429])(
    'returns structured upstream %s failures',
    async (status) => {
      updateEntity.mockResolvedValueOnce({
        status,
        body: { message: 'Dabus rejected request' },
      });
      const result = await request(app)
        .post('/service/api/dabus/simulate-webhook')
        .send({
          endpoint: 'Company',
          command: 'Name',
          identifier: 'company',
          body: {},
          queryParams: {},
        });
      expect(result.status).toBe(status);
      expect(result.body).toMatchObject({
        status,
        endpoint: 'Company',
        identifier: 'company',
        outcome: 'failed',
        message: 'Dabus rejected request',
        updatedEntity: { message: 'Dabus rejected request' },
      });
    }
  );

  it('returns a structured 502 for network errors', async () => {
    updateEntity.mockRejectedValueOnce(new Error('connection failed'));
    const result = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({
        endpoint: 'Company',
        command: 'Name',
        identifier: 'x',
        body: {},
        queryParams: {},
      });
    expect(result.status).toBe(502);
    expect(result.body).toMatchObject({
      status: 502,
      endpoint: 'Company',
      identifier: 'x',
      outcome: 'failed',
      updatedEntity: null,
    });
  });

  it('rejects invalid endpoints and traversal identifiers', async () => {
    const body = {
      endpoint: 'Product',
      command: 'SKU',
      identifier: '../outside',
      body: { sku: 'sku', name: 'X', price: 1 },
    };
    expect(
      (
        await request(app)
          .post('/service/api/dabus/simulate-webhook')
          .send(body)
      ).status
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/service/api/dabus/simulate-webhook')
          .send({ ...body, endpoint: 'Unknown' })
      ).status
    ).toBe(400);
    expect(updateEntity).not.toHaveBeenCalled();
  });
});

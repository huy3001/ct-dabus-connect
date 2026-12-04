import request from 'supertest';
import app from '../../src/app';
import { DabusJobsClient, getDabusClient } from '../../src/clients/dabus';
import { createApiRoot } from '../../src/clients/commercetools';

jest.mock('../../src/utils/config.utils');
jest.mock('../../src/clients/commercetools');
jest.mock('../../src/clients/dabus', () => {
  const actual = jest.requireActual('../../src/clients/dabus');
  return { ...actual, getDabusClient: jest.fn() };
});

describe('REST command simulation', () => {
  const updateEntity = jest.fn();
  const createEntity = jest.fn();
  const categoryPost = jest.fn();
  const original = process.env.SKIP_MC_AUTH;

  beforeEach(() => {
    process.env.SKIP_MC_AUTH = 'true';
    updateEntity.mockReset().mockResolvedValue({
      status: 200,
      body: { success: true },
    });
    createEntity.mockReset().mockResolvedValue({
      status: 201,
      body: { id: 'dabus-entity' },
    });
    categoryPost
      .mockReset()
      .mockReturnValue({ execute: jest.fn().mockResolvedValue({ body: { id: 'ct-category' } }) });
    const client = new DabusJobsClient({
      baseUrl: 'https://dabus.example',
      authUrl: 'local-bypass',
      clientId: 'id',
      clientSecret: 'secret',
    });
    client.updateEntity = updateEntity;
    client.createEntity = createEntity;
    jest.mocked(getDabusClient).mockReturnValue(client);
    jest.mocked(createApiRoot).mockReturnValue({
      categories: () => ({ post: categoryPost }),
    } as unknown as ReturnType<typeof createApiRoot>);
  });

  afterAll(() => {
    if (original === undefined) delete process.env.SKIP_MC_AUTH;
    else process.env.SKIP_MC_AUTH = original;
  });

  it.each([
    [
      'Category',
      'Update Category by Name',
      'category name',
      { code: 'cat', name: 'old name' },
      { code: 'cat', name: 'category name' },
    ],
    [
      'Company',
      'Update Company by Name',
      'company name',
      { name: 'old name' },
      { name: 'company name' },
    ],
    [
      'Customer',
      'Update Customer by Email',
      'customer@example.com',
      { email: 'old@example.com', first_name: 'Jane', last_name: 'Doe' },
      {
        email: 'customer@example.com',
        first_name: 'Jane',
        last_name: 'Doe',
      },
    ],
    [
      'Product',
      'Update Product by SKU',
      'new-sku',
      { sku: 'old-sku', name: 'Product', price: 99.95 },
      { sku: 'new-sku', name: 'Product', price: 99.95 },
    ],
  ])(
    'forwards Update %s with identifier and query parameters',
    async (endpoint, command, identifier, body, expectedBody) => {
      const result = await request(app)
        .post('/service/api/dabus/simulate-webhook')
        .send({
          method: 'PUT',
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
        command,
        identifier,
        outcome: 'updated',
        message: 'Dabus entity updated',
        updatedEntity: { success: true },
      });
      expect(updateEntity).toHaveBeenCalledWith(
        endpoint,
        identifier,
        expectedBody,
        { locale: 'en' }
      );
    }
  );

  it.each([
    [
      'Order',
      'Create Order',
      {
        order_number: 'ORDER-1',
        status: 'processing',
        customer: {
          identifier: 'cust-1',
          email: 'customer@example.com',
          first_name: 'Jane',
          last_name: 'Doe',
        },
      },
    ],
    ['Company', 'Create Company', { name: 'Acme', email: 'a@acme.com' }],
    [
      'Customer',
      'Create Customer',
      { email: 'jane@example.com', first_name: 'Jane', last_name: 'Doe' },
    ],
    ['Product', 'Create Product', { sku: 'SKU-1', name: 'Product', price: 12 }],
  ])('forwards Create %s using Dabus create operation', async (endpoint, command, body) => {
    const result = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({ method: 'POST', endpoint, command, body, queryParams: {} });

    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({
      status: 201,
      endpoint,
      command,
      outcome: 'created',
      message: 'Dabus entity created',
      updatedEntity: { id: 'dabus-entity' },
    });
    expect(createEntity).toHaveBeenCalledWith(endpoint, body, {});
  });

  it('creates a commercetools Category from the Dabus payload', async () => {
    const result = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({
        method: 'POST',
        endpoint: 'Category',
        command: 'Create Category',
        body: { parent_code: null, name: 'Hats', code: 'hats', position: 1 },
        queryParams: {},
      });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      status: 200,
      endpoint: 'Category',
      command: 'Create Category',
      identifier: 'hats',
      outcome: 'created',
      message: 'Category created in commercetools',
      updatedEntity: { id: 'ct-category' },
    });
    expect(categoryPost).toHaveBeenCalledWith({
      body: {
        key: 'hats',
        name: { 'en-US': 'Hats' },
        slug: { 'en-US': 'hats' },
        orderHint: '0.1',
      },
    });
    expect(createEntity).not.toHaveBeenCalled();
  });

  it('rejects a command that does not match endpoint and method', async () => {
    const result = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({
        method: 'POST',
        endpoint: 'Product',
        command: 'Update Product by SKU',
        body: {},
      });
    expect(result.status).toBe(400);
    expect(createEntity).not.toHaveBeenCalled();
    expect(updateEntity).not.toHaveBeenCalled();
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
          method: 'PUT',
          endpoint: 'Company',
          command: 'Update Company by Name',
          identifier: 'company',
          body: { name: 'company' },
          queryParams: {},
        });
      expect(result.status).toBe(status);
      expect(result.body).toMatchObject({
        status,
        endpoint: 'Company',
        command: 'Update Company by Name',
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
        method: 'PUT',
        endpoint: 'Company',
        command: 'Update Company by Name',
        identifier: 'x',
        body: { name: 'x' },
        queryParams: {},
      });
    expect(result.status).toBe(502);
    expect(result.body).toMatchObject({
      status: 502,
      endpoint: 'Company',
      command: 'Update Company by Name',
      identifier: 'x',
      outcome: 'failed',
      message: 'connection failed',
      updatedEntity: null,
    });
  });
});

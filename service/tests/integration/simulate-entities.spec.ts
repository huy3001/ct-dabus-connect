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
  const companyPost = jest.fn();
  const customerPost = jest.fn();
  const productPost = jest.fn();
  const orderPost = jest.fn();
  const productTypesGet = jest.fn();
  const original = process.env.SKIP_MC_AUTH;
  const originalProductTypeKey = process.env.CTP_DEFAULT_PRODUCT_TYPE_KEY;

  beforeEach(() => {
    process.env.SKIP_MC_AUTH = 'true';
    process.env.CTP_DEFAULT_PRODUCT_TYPE_KEY = '';
    updateEntity.mockReset().mockResolvedValue({
      status: 200,
      body: { success: true },
    });
    createEntity.mockReset().mockResolvedValue({
      status: 201,
      body: { id: 'dabus-entity' },
    });
    categoryPost.mockReset().mockReturnValue({
      execute: jest.fn().mockResolvedValue({ body: { id: 'ct-category' } }),
    });
    for (const post of [companyPost, productPost, orderPost]) {
      post.mockReset().mockReturnValue({
        execute: jest.fn().mockResolvedValue({ body: { id: 'ct-id' } }),
      });
    }
    customerPost.mockReset().mockReturnValue({
      execute: jest
        .fn()
        .mockResolvedValue({ body: { customer: { id: 'ct-id' } } }),
    });
    productTypesGet.mockReset().mockReturnValue({
      execute: jest
        .fn()
        .mockResolvedValue({ body: { results: [{ id: 'type-id' }] } }),
    });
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
      businessUnits: () => ({ post: companyPost }),
      customers: () => ({ post: customerPost }),
      products: () => ({ post: productPost }),
      productTypes: () => ({ get: productTypesGet }),
      orders: () => ({ importOrder: () => ({ post: orderPost }) }),
    } as unknown as ReturnType<typeof createApiRoot>);
  });

  afterAll(() => {
    if (original === undefined) delete process.env.SKIP_MC_AUTH;
    else process.env.SKIP_MC_AUTH = original;
    if (originalProductTypeKey === undefined)
      delete process.env.CTP_DEFAULT_PRODUCT_TYPE_KEY;
    else process.env.CTP_DEFAULT_PRODUCT_TYPE_KEY = originalProductTypeKey;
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
    [
      'Company',
      'Create Company',
      { identifier: 'acme', name: 'Acme', email: 'a@acme.com' },
    ],
    [
      'Customer',
      'Create Customer',
      {
        identifier: 'example-password',
        email: 'jane@example.com',
        first_name: 'Jane',
        last_name: 'Doe',
      },
    ],
    ['Product', 'Create Product', { sku: 'SKU-1', name: 'Product', price: 12 }],
  ])('creates %s in commercetools', async (endpoint, command, body) => {
    const result = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({ method: 'POST', endpoint, command, body, queryParams: {} });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      status: 200,
      endpoint,
      command,
      outcome: 'created',
      updatedEntity: { id: 'ct-id' },
    });
    const calls = {
      Order: orderPost,
      Company: companyPost,
      Customer: customerPost,
      Product: productPost,
    };
    expect(calls[endpoint as keyof typeof calls]).toHaveBeenCalledTimes(1);
    expect(createEntity).not.toHaveBeenCalled();
  });

  it('uses the configured default Product Type key', async () => {
    process.env.CTP_DEFAULT_PRODUCT_TYPE_KEY = 'default-type';
    const result = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({
        method: 'POST',
        endpoint: 'Product',
        command: 'Create Product',
        body: { sku: 'sku' },
      });
    expect(result.status).toBe(200);
    expect(productPost).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          productType: { typeId: 'product-type', key: 'default-type' },
        }),
      })
    );
    expect(productTypesGet).not.toHaveBeenCalled();
  });

  it('uses a configured Product Type key and handles a missing type', async () => {
    const body = {
      sku: 'sku',
      name: 'Product',
      price: 2,
      product_type_key: 'custom-type',
    };
    const payload = {
      method: 'POST',
      endpoint: 'Product',
      command: 'Create Product',
      body,
    };
    expect(
      (
        await request(app)
          .post('/service/api/dabus/simulate-webhook')
          .send(payload)
      ).status
    ).toBe(200);
    expect(productPost).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          productType: { typeId: 'product-type', key: 'custom-type' },
        }),
      })
    );
    expect(productTypesGet).not.toHaveBeenCalled();
    productTypesGet.mockReturnValueOnce({
      execute: jest.fn().mockResolvedValue({ body: { results: [] } }),
    });
    const missing = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({ ...payload, body: { ...body, product_type_key: undefined } });
    expect(missing.status).toBe(400);
    expect(missing.body.message).toMatch(/No Product Type/);
  });

  it('returns structured commercetools API errors', async () => {
    companyPost.mockReturnValueOnce({
      execute: jest.fn().mockRejectedValue({
        statusCode: 409,
        body: { message: 'Duplicate key' },
      }),
    });
    const result = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({
        method: 'POST',
        endpoint: 'Company',
        command: 'Create Company',
        body: { identifier: 'acme', name: 'Acme', email: 'a@acme.com' },
      });
    expect(result.status).toBe(409);
    expect(result.body).toMatchObject({
      outcome: 'failed',
      message: 'Duplicate key',
      updatedEntity: { message: 'Duplicate key' },
    });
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

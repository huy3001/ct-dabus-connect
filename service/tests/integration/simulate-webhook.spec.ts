import { createSessionAuthVerifier } from '@commercetools-backend/express';
import request from 'supertest';
import app from '../../src/app';
import { createApiRoot } from '../../src/clients/commercetools';

jest.mock('../../src/utils/config.utils');
jest.mock('../../src/clients/commercetools');
jest.mock('@commercetools-backend/express', () => ({
  createSessionAuthVerifier: jest.fn(),
}));

describe('POST /service/api/dabus/simulate-webhook', () => {
  const originalEnv = { ...process.env };
  const verify = jest.fn();
  const get = jest.fn();
  const post = jest.fn();
  const order = { id: 'order-id', orderState: 'Open', version: 1 };

  beforeEach(() => {
    verify.mockReset();
    get.mockReset();
    post.mockReset();
    process.env.SKIP_MC_AUTH = 'false';
    process.env.MC_APP_URL = 'https://service.example';
    process.env.MC_ISSUER = 'aws-us';
    verify.mockImplementation(async (req: object) => {
      Object.assign(req, {
        session: {
          projectKey: 'mockedProjectKey',
          userPermissions: ['canManageDabusJobs'],
        },
      });
    });
    jest.mocked(createSessionAuthVerifier).mockReturnValue(verify);
    get.mockReturnValue({
      execute: jest.fn().mockResolvedValue({ body: order }),
    });
    post.mockReturnValue({
      execute: jest.fn().mockResolvedValue({
        body: { ...order, version: 2, orderState: 'Confirmed' },
      }),
    });
    jest.mocked(createApiRoot).mockReturnValue({
      orders: () => ({ withOrderNumber: () => ({ get, post }) }),
    } as unknown as ReturnType<typeof createApiRoot>);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.clearAllMocks();
  });

  it('updates the order through the webhook logic and returns the updated order', async () => {
    const response = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({
        order_number: 'o1',
        status: 'processing',
        tracking_number: 'track',
      });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      status: 200,
      orderNumber: 'o1',
      outcome: 'updated',
      updatedOrder: { orderState: 'Confirmed' },
    });

    expect(post).toHaveBeenCalledWith({
      body: {
        version: 1,
        actions: [
          { action: 'changeOrderState', orderState: 'Confirmed' },
          {
            action: 'setCustomType',
            type: { typeId: 'type', key: 'dabus-order-sync-metadata' },
            fields: { lastUpdatedBy: 'dabus', dabusSyncStatus: 'SYNCED' },
          },
        ],
      },
    });
  });

  it('accepts the new order simulation contract', async () => {
    const response = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({
        endpoint: 'Order',
        method: 'PUT',
        command: 'Update Order by Order Number',
        identifier: 'o1',
        body: { status: 'processing' },
        queryParams: {},
      });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      status: 200,
      endpoint: 'Order',
      identifier: 'o1',
      outcome: 'updated',
      message: 'Order updated',
      updatedEntity: { orderState: 'Confirmed' },
    });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('returns structured errors for invalid nested orders', async () => {
    const response = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({
        endpoint: 'Order',
        method: 'PUT',
        command: 'Update Order by Order Number',
        identifier: 'o1',
        body: { status: 'invalid' },
        queryParams: {},
      });
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      status: 400,
      endpoint: 'Order',
      identifier: 'o1',
      outcome: 'failed',
      updatedEntity: null,
    });
  });

  it('reports an unmapped status without updating the order', async () => {
    const response = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({ order_number: 'o1', status: 'shipped' });
    expect(response.status).toBe(200);
    expect(response.body.outcome).toBe('unchanged');
    expect(post).not.toHaveBeenCalled();
  });

  it('reports invalid input and missing orders', async () => {
    const invalid = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({ order_number: ' ', status: 'processing' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.outcome).toBe('invalid');
    get.mockReturnValue({
      execute: jest.fn().mockRejectedValue({ statusCode: 404 }),
    });
    const missing = await request(app)
      .post('/service/api/dabus/simulate-webhook')
      .send({ order_number: 'missing', status: 'pending' });
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ status: 404, outcome: 'not-found' });
  });

  it('denies view-only and invalid sessions before touching orders', async () => {
    verify
      .mockImplementationOnce(async (req: object) => {
        Object.assign(req, {
          session: {
            projectKey: 'mockedProjectKey',
            userPermissions: ['canViewDabusJobs'],
          },
        });
      })
      .mockRejectedValueOnce(new Error('Invalid token'));
    const body = { order_number: 'o1', status: 'processing' };
    expect(
      (
        await request(app)
          .post('/service/api/dabus/simulate-webhook')
          .send(body)
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/service/api/dabus/simulate-webhook')
          .send(body)
      ).status
    ).toBe(401);
    expect(createApiRoot).not.toHaveBeenCalled();
  });
});

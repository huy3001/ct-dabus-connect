import { createHash, timingSafeEqual } from 'node:crypto';
import { Request, Response } from 'express';
import type { Order, OrderUpdateAction } from '@commercetools/platform-sdk';
import type { ByProjectKeyRequestBuilder } from '@commercetools/platform-sdk/dist/declarations/src/generated/client/by-project-key-request-builder';
import { createApiRoot } from '../clients/commercetools';
import { DabusApiError, getDabusClient } from '../clients/dabus';
import CustomError from '../errors/custom.error';
import { logger } from '../utils/logger.utils';

export const CUSTOM_TYPE_KEY = 'dabus-order-sync-metadata';
export const WEBHOOK_SECRET_HEADER = 'x-dabus-webhook-secret';

// Dabus statuses without an entry have no commercetools order state equivalent.
const ORDER_STATE_BY_STATUS: Record<
  string,
  'Open' | 'Confirmed' | 'Complete' | 'Cancelled'
> = {
  pending: 'Open',
  processing: 'Confirmed',
  complete: 'Complete',
  canceled: 'Cancelled',
};

const KNOWN_STATUSES = [
  'canceled',
  'closed',
  'complete',
  'holded',
  'pending',
  'processing',
  'shipped',
  'returned',
];

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

export function isAuthorized(header: unknown, secret: string): boolean {
  return (
    typeof header === 'string' &&
    timingSafeEqual(digest(header), digest(secret))
  );
}

interface WebhookPayload {
  order_number: string;
  status: string;
}

function parsePayload(body: unknown): WebhookPayload {
  if (typeof body === 'object' && body !== null) {
    const { order_number: orderNumber, status } = body as Record<
      string,
      unknown
    >;
    if (
      typeof orderNumber === 'string' &&
      orderNumber.trim().length > 0 &&
      typeof status === 'string' &&
      KNOWN_STATUSES.includes(status)
    ) {
      return { order_number: orderNumber, status };
    }
  }
  throw new CustomError(
    400,
    'Bad request: expected order_number and a valid Dabus order status'
  );
}

async function applyStatus(
  apiRoot: ByProjectKeyRequestBuilder,
  { order_number: orderNumber, status }: WebhookPayload
): Promise<{
  outcome: 'updated' | 'unchanged' | 'not-found';
  order: Order | null;
}> {
  const targetState = ORDER_STATE_BY_STATUS[status];

  for (let attempt = 1; ; attempt++) {
    let order;
    try {
      ({ body: order } = await apiRoot
        .orders()
        .withOrderNumber({ orderNumber })
        .get()
        .execute());
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404) {
        return { outcome: 'not-found', order: null };
      }
      throw error;
    }

    // Writing nothing keeps lastUpdatedBy from suppressing the next commercetools change.
    if (!targetState || order.orderState === targetState) {
      return { outcome: 'unchanged', order };
    }

    const fields = { lastUpdatedBy: 'dabus', dabusSyncStatus: 'SYNCED' };
    const actions: OrderUpdateAction[] = [
      { action: 'changeOrderState', orderState: targetState },
      ...(order.custom
        ? Object.entries(fields).map(([name, value]) => ({
            action: 'setCustomField' as const,
            name,
            value,
          }))
        : [
            {
              action: 'setCustomType' as const,
              type: { typeId: 'type' as const, key: CUSTOM_TYPE_KEY },
              fields,
            },
          ]),
    ];
    try {
      const { body: updatedOrder } = await apiRoot
        .orders()
        .withOrderNumber({ orderNumber })
        .post({ body: { version: order.version, actions } })
        .execute();
      return { outcome: 'updated', order: updatedOrder };
    } catch (error) {
      if (
        (error as { statusCode?: number }).statusCode !== 409 ||
        attempt >= 3
      ) {
        throw error;
      }
    }
  }
}

/** POST /service/webhooks/dabus */
export const post = async (request: Request, response: Response) => {
  const secret = process.env.DABUS_WEBHOOK_SECRET;
  if (!secret) {
    throw new CustomError(500, 'DABUS_WEBHOOK_SECRET is not configured');
  }
  if (!isAuthorized(request.header(WEBHOOK_SECRET_HEADER), secret)) {
    throw new CustomError(401, 'Unauthorized');
  }

  const payload = parsePayload(request.body);
  const { outcome } = await applyStatus(createApiRoot(), payload);
  logger.info(`Dabus webhook for order ${payload.order_number}: ${outcome}`);

  if (outcome === 'not-found') {
    throw new CustomError(404, 'Order not found');
  }
  response.status(204).send();
};

/** POST /service/api/dabus/simulate-webhook */
export const simulate = async (request: Request, response: Response) => {
  const raw: unknown = request.body;
  if (typeof raw === 'object' && raw !== null && 'endpoint' in raw) {
    const input = raw as Record<string, unknown>;
    const endpoint = typeof input.endpoint === 'string' ? input.endpoint : null;
    const identifier =
      typeof input.identifier === 'string' ? input.identifier.trim() : '';
    const fail = (
      status: number,
      message: string,
      updatedEntity: unknown = null
    ) =>
      response.status(status).json({
        status,
        endpoint,
        identifier,
        outcome: 'failed',
        message,
        updatedEntity,
      });
    try {
      const endpoints = ['Order', 'Category', 'Company', 'Customer', 'Product'];
      const commands = ['Status', 'Name', 'Email', 'SKU'];
      if (
        typeof input.endpoint !== 'string' ||
        !endpoints.includes(input.endpoint) ||
        typeof input.command !== 'string' ||
        !commands.includes(input.command) ||
        typeof input.identifier !== 'string' ||
        !input.identifier.trim() ||
        (input.body !== undefined &&
          (typeof input.body !== 'object' ||
            input.body === null ||
            Array.isArray(input.body))) ||
        (input.queryParams !== undefined &&
          (typeof input.queryParams !== 'object' ||
            input.queryParams === null ||
            Array.isArray(input.queryParams) ||
            Object.values(input.queryParams).some(
              (value) => typeof value !== 'string'
            )))
      ) {
        throw new CustomError(400, 'Invalid simulation request');
      }
      if (
        identifier
          .split(/[\\/]/)
          .some((segment) => segment === '.' || segment === '..')
      ) {
        throw new CustomError(400, 'Invalid identifier');
      }
      const body = (input.body ??
        (input.endpoint === 'Order' ? input : {})) as Record<string, unknown>;
      const query = (input.queryParams ?? {}) as Record<string, string>;
      if (input.endpoint === 'Order') {
        if (Object.keys(query).length)
          throw new CustomError(
            400,
            'Order webhooks do not support query parameters'
          );
        const orderBody = {
          ...body,
          order_number: body.order_number || identifier,
        };
        if (orderBody.order_number !== identifier)
          throw new CustomError(400, 'Order number must match the identifier');
        const payload = parsePayload(orderBody);
        const { outcome, order } = await applyStatus(createApiRoot(), payload);
        logger.info(
          `Simulated Dabus webhook for order ${payload.order_number}: ${outcome}`
        );
        const status = outcome === 'not-found' ? 404 : 200;
        response.status(status).json({
          status,
          endpoint: 'Order',
          identifier,
          outcome,
          message:
            outcome === 'not-found'
              ? 'Order not found'
              : outcome === 'unchanged'
                ? 'No order update was needed or the status has no mapped order state.'
                : 'Order updated',
          updatedEntity: order,
        });
        return;
      }
      const endpoint = input.endpoint as
        'Category' | 'Company' | 'Customer' | 'Product';
      const identifierField =
        endpoint === 'Product'
          ? 'sku'
          : endpoint === 'Customer'
            ? 'email'
            : 'name';
      const entityBody: Record<string, unknown> = {
        [identifierField]: identifier,
        ...body,
      };
      const required: Record<typeof endpoint, string[]> = {
        Category: ['code'],
        Company: ['name'],
        Customer: ['email', 'first_name', 'last_name'],
        Product: ['sku', 'name'],
      };
      if (
        required[endpoint].some(
          (field) =>
            typeof entityBody[field] !== 'string' ||
            !(entityBody[field] as string).trim()
        ) ||
        (endpoint === 'Product' &&
          (typeof entityBody.price !== 'number' ||
            !Number.isFinite(entityBody.price)))
      ) {
        throw new CustomError(400, `Invalid ${endpoint} body`);
      }
      const result = await getDabusClient().updateEntity(
        endpoint,
        identifier,
        entityBody,
        query
      );
      const failed = result.status >= 400;
      const upstreamMessage =
        typeof result.body === 'object' &&
        result.body !== null &&
        'message' in result.body &&
        typeof result.body.message === 'string'
          ? result.body.message
          : failed
            ? `Dabus request failed with status ${result.status}`
            : 'Dabus entity updated';
      response.status(result.status === 204 ? 200 : result.status).json({
        status: result.status,
        endpoint,
        identifier,
        outcome: failed ? 'failed' : 'updated',
        message: upstreamMessage,
        updatedEntity: result.body,
      });
      return;
    } catch (error) {
      if (error instanceof CustomError && error.statusCode === 400) {
        fail(400, error.message);
        return;
      }
      logger.error(`Simulation failed: ${String(error)}`);
      if (error instanceof DabusApiError) {
        fail(502, 'Unable to communicate with Dabus.');
      } else {
        fail(502, 'Unable to complete the simulation.');
      }
      return;
    }
  }
  let payload: WebhookPayload;
  try {
    payload = parsePayload(request.body);
  } catch (error) {
    if (!(error instanceof CustomError)) throw error;
    response.status(400).json({
      status: 400,
      endpoint: 'Order',
      identifier: null,
      orderNumber: null,
      outcome: 'invalid',
      message: error.message,
      updatedEntity: null,
      updatedOrder: null,
    });
    return;
  }

  try {
    const { outcome, order } = await applyStatus(createApiRoot(), payload);
    logger.info(
      `Simulated Dabus webhook for order ${payload.order_number}: ${outcome}`
    );
    const status = outcome === 'not-found' ? 404 : 200;
    response.status(status).json({
      status,
      endpoint: 'Order',
      identifier: payload.order_number,
      orderNumber: payload.order_number,
      outcome,
      message:
        outcome === 'not-found'
          ? 'Order not found'
          : outcome === 'unchanged'
            ? 'No order update was needed or the status has no mapped order state.'
            : 'Order updated',
      updatedEntity: order,
      updatedOrder: order,
    });
  } catch (error) {
    logger.error(`Simulation failed: ${String(error)}`);
    response.status(502).json({
      status: 502,
      endpoint: 'Order',
      identifier: payload.order_number,
      orderNumber: payload.order_number,
      outcome: 'failed',
      message: 'Unable to complete the simulation.',
      updatedEntity: null,
      updatedOrder: null,
    });
  }
};

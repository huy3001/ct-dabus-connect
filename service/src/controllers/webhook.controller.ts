import { createHash, timingSafeEqual } from 'node:crypto';
import { Request, Response } from 'express';
import type { Order, OrderUpdateAction } from '@commercetools/platform-sdk';
import type { ByProjectKeyRequestBuilder } from '@commercetools/platform-sdk/dist/declarations/src/generated/client/by-project-key-request-builder';
import { createApiRoot } from '../clients/commercetools';
import { DabusApiError, getDabusClient } from '../clients/dabus';
import CustomError from '../errors/custom.error';
import { mapDabusCategoryToCtDraft } from '../mappers/category.mapper';
import {
  mapDabusAttributeToCtDraft,
  mapDabusInventoryItemToCtDraft,
  mapDabusInventorySourceToCtDraft,
} from '../mappers/catalog-inventory.mapper';
import {
  mapDabusCompanyToCtDraft,
  mapDabusCustomerToCtDraft,
  mapDabusOrderToCtDraft,
  mapDabusProductToCtDraft,
} from '../mappers/creation.mapper';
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

type SimulationEndpoint =
  | 'Order'
  | 'Category'
  | 'Company'
  | 'Customer'
  | 'Product'
  | 'Attribute'
  | 'Inventory Source'
  | 'Inventory Item';
type SimulationMethod = 'POST' | 'PUT';

const COMMAND_BY_ENDPOINT: Record<
  SimulationEndpoint,
  Record<SimulationMethod, string>
> = {
  Order: {
    POST: 'Create Order',
    PUT: 'Update Order by Order Number',
  },
  Category: {
    POST: 'Create Category',
    PUT: 'Update Category by Name',
  },
  Company: {
    POST: 'Create Company',
    PUT: 'Update Company by Name',
  },
  Customer: {
    POST: 'Create Customer',
    PUT: 'Update Customer by Email',
  },
  Product: {
    POST: 'Create Product',
    PUT: 'Update Product by SKU',
  },
  Attribute: {
    POST: 'Create Attribute',
    PUT: 'Update Attribute by Code'
  },
  'Inventory Source': {
    POST: 'Create Inventory Source',
    PUT: 'Update Inventory Source by Code',
  },
  'Inventory Item': {
    POST: 'Create Inventory Entry',
    PUT: 'Update Inventory Entry by SKU',
  },
};

const CREATE_IDENTIFIER_FIELD: Record<SimulationEndpoint, string> = {
  Order: 'order_number',
  Category: 'code',
  Company: 'name',
  Customer: 'email',
  Product: 'sku',
  Attribute: 'code',
  'Inventory Source': 'code',
  'Inventory Item': 'sku',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getUpstreamMessage(body: unknown, status: number): string {
  if (isRecord(body) && typeof body.message === 'string') return body.message;
  return status >= 400
    ? `Upstream request failed with status ${status}`
    : 'Request completed';
}

function getErrorDetails(error: unknown): { status: number; message: string } {
  const details = isRecord(error) ? error : {};
  const responseDetails = isRecord(details.response) ? details.response : {};
  const responseData = isRecord(responseDetails.data)
    ? responseDetails.data
    : {};
  const status =
    typeof responseDetails.status === 'number'
      ? responseDetails.status
      : typeof details.statusCode === 'number'
        ? details.statusCode
        : error instanceof DabusApiError
          ? error.status
          : undefined;
  return {
    status: status && status >= 400 ? status : 502,
    message:
      typeof responseData.message === 'string'
        ? responseData.message
        : error instanceof Error
          ? error.message
          : 'Simulation failed',
  };
}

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
const simulateLegacy = async (request: Request, response: Response) => {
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

export const simulate = async (request: Request, response: Response) => {
  if (isRecord(request.body) && 'endpoint' in request.body) {
    await simulateRestCommand(request, response, request.body);
    return;
  }
  await simulateLegacy(request, response);
};

async function simulateRestCommand(
  request: Request,
  response: Response,
  input: Record<string, unknown>
): Promise<void> {
  const endpoint = input.endpoint;
  const command = input.command;
  let identifier =
    typeof input.identifier === 'string' ? input.identifier.trim() : '';
  const fail = (
    status: number,
    message: string,
    updatedEntity: unknown = null
  ) => {
    response.status(status).json({
      status,
      endpoint,
      command,
      identifier,
      outcome: 'failed',
      message,
      updatedEntity,
    });
  };

  try {
    if (
      typeof endpoint !== 'string' ||
      !Object.prototype.hasOwnProperty.call(COMMAND_BY_ENDPOINT, endpoint) ||
      typeof command !== 'string' ||
      (input.method !== 'POST' && input.method !== 'PUT') ||
      !isRecord(input.body) ||
      (input.queryParams !== undefined &&
        (!isRecord(input.queryParams) ||
          Object.values(input.queryParams).some(
            (value) => typeof value !== 'string'
          )))
    ) {
      throw new CustomError(400, 'Invalid simulation request');
    }

    const simulationEndpoint = endpoint as SimulationEndpoint;
    const method = input.method as SimulationMethod;
    const expectedCommand = COMMAND_BY_ENDPOINT[simulationEndpoint][method];
    if (command !== expectedCommand) {
      throw new CustomError(
        400,
        `Command must be "${expectedCommand}" for ${method} ${endpoint}`
      );
    }
    const body = input.body;
    const query = (input.queryParams ?? {}) as Record<string, string>;
    if (method === 'POST' && !identifier) {
      const field = CREATE_IDENTIFIER_FIELD[simulationEndpoint];
      const value = body[field];
      identifier = typeof value === 'string' ? value.trim() : '';
    }
    if (method === 'PUT' && !identifier) {
      throw new CustomError(400, 'Identifier is required for update commands');
    }
    if (
      identifier
        .split(/[\\/]/)
        .some((segment) => segment === '.' || segment === '..')
    ) {
      throw new CustomError(400, 'Invalid identifier');
    }

    if (simulationEndpoint === 'Order' && method === 'PUT') {
      const orderBody = {
        ...body,
        order_number: body.order_number || identifier,
      };
      if (orderBody.order_number !== identifier) {
        throw new CustomError(400, 'Order number must match the identifier');
      }
      const payload = parsePayload(orderBody);
      const { outcome, order } = await applyStatus(createApiRoot(), payload);
      const status = outcome === 'not-found' ? 404 : 200;
      response.status(status).json({
        status,
        endpoint,
        command,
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

    if (simulationEndpoint === 'Category' && method === 'POST') {
      const categoryDraft = (() => {
        try {
          return mapDabusCategoryToCtDraft(body);
        } catch (error) {
          throw new CustomError(
            400,
            error instanceof Error ? error.message : 'Invalid Category body'
          );
        }
      })();
      const { body: createdCategory } = await createApiRoot()
        .categories()
        .post({ body: categoryDraft })
        .execute();
      response.status(200).json({
        status: 200,
        endpoint,
        command,
        identifier,
        outcome: 'created',
        message: 'Category created in commercetools',
        updatedEntity: createdCategory,
      });
      return;
    }

    if (method === 'POST') {
      const field = CREATE_IDENTIFIER_FIELD[simulationEndpoint];
      const value =
        simulationEndpoint === 'Company'
          ? body.identifier || body.name
          : body[field];
      identifier = typeof value === 'string' ? value.trim() : '';
      if (Object.keys(query).length)
        throw new CustomError(
          400,
          'Query parameters are not supported for commercetools creation'
        );

      const apiRoot = createApiRoot();
      let updatedEntity: unknown;
      let message: string;
      switch (simulationEndpoint) {
        case 'Attribute': {
          const draft = mapDabusAttributeToCtDraft(body);
          const configuredKey =
            body.product_type_key ||
            process.env.CTP_DEFAULT_PRODUCT_TYPE_KEY ||
            undefined;
          if (
            configuredKey &&
            (typeof configuredKey !== 'string' || !configuredKey.trim())
          )
            throw new CustomError(
              400,
              'product_type_key must be a non-empty string'
            );
          const productTypes = apiRoot.productTypes();
          const productType =
            typeof configuredKey === 'string'
              ? (
                  await productTypes
                    .withKey({ key: configuredKey.trim() })
                    .get()
                    .execute()
                ).body
              : (await productTypes.get({ queryArgs: { limit: 1 } }).execute())
                  .body.results[0];
          if (!productType)
            throw new CustomError(400, 'No Product Type exists in the project');
          updatedEntity = (
            await productTypes
              .withId({ ID: productType.id })
              .post({
                body: {
                  version: productType.version,
                  actions: [
                    { action: 'addAttributeDefinition', attribute: draft },
                  ],
                },
              })
              .execute()
          ).body;
          message = `Attribute "${body.code}" added to Product Type "${productType.key || productType.name}"`;
          break;
        }
        case 'Inventory Source': {
          const draft = mapDabusInventorySourceToCtDraft(body);
          updatedEntity = (
            await apiRoot.channels().post({ body: draft }).execute()
          ).body;
          message = 'Inventory Channel created in commercetools';
          break;
        }
        case 'Inventory Item': {
          const draft = mapDabusInventoryItemToCtDraft(
            body,
            typeof input.identifier === 'string' ? input.identifier : ''
          );
          identifier = draft.key || draft.sku;
          updatedEntity = (
            await apiRoot.inventory().post({ body: draft }).execute()
          ).body;
          message = 'Inventory Entry created in commercetools';
          break;
        }
        case 'Company': {
          const draft = mapDabusCompanyToCtDraft(body);
          updatedEntity = (
            await apiRoot.businessUnits().post({ body: draft }).execute()
          ).body;
          message = 'Business Unit created in commercetools';
          break;
        }
        case 'Customer': {
          const draft = mapDabusCustomerToCtDraft(body);
          updatedEntity = (
            await apiRoot.customers().post({ body: draft }).execute()
          ).body.customer;
          message = 'Customer created in commercetools';
          break;
        }
        case 'Product': {
          const configuredKey =
            body.product_type_key ||
            process.env.CTP_DEFAULT_PRODUCT_TYPE_KEY ||
            undefined;
          if (
            configuredKey &&
            (typeof configuredKey !== 'string' || !configuredKey.trim())
          )
            throw new CustomError(
              400,
              'product_type_key must be a non-empty string'
            );
          const productType =
            typeof configuredKey === 'string'
              ? { typeId: 'product-type' as const, key: configuredKey.trim() }
              : await (async () => {
                  const result = await apiRoot
                    .productTypes()
                    .get({ queryArgs: { limit: 1 } })
                    .execute();
                  const first = result.body.results[0];
                  if (!first)
                    throw new CustomError(
                      400,
                      'No Product Type exists in the project'
                    );
                  return { typeId: 'product-type' as const, id: first.id };
                })();
          const draft = mapDabusProductToCtDraft(body, productType, Date.now());
          updatedEntity = (
            await apiRoot.products().post({ body: draft }).execute()
          ).body;
          message = 'Product created in commercetools';
          break;
        }
        case 'Order': {
          const draft = mapDabusOrderToCtDraft(body);
          updatedEntity = (
            await apiRoot.orders().importOrder().post({ body: draft }).execute()
          ).body;
          message = 'Order imported into commercetools';
          break;
        }
        default:
          throw new CustomError(400, 'Unsupported create endpoint');
      }
      response.status(200).json({
        status: 200,
        endpoint,
        command,
        identifier,
        outcome: 'created',
        message,
        updatedEntity,
      });
      return;
    }

    const field = CREATE_IDENTIFIER_FIELD[simulationEndpoint];
    if (
      simulationEndpoint === 'Inventory Item' &&
      (typeof body.source_code !== 'string' ||
        !body.source_code.trim() ||
        body.source_code
          .split(/[\\/]/)
          .some((part) => part === '.' || part === '..'))
    )
      throw new CustomError(400, 'A valid source_code is required');
    const updateField = simulationEndpoint === 'Category' ? 'name' : field;
    const entityBody =
      method === 'PUT' ? { ...body, [updateField]: identifier } : body;
    const requiredFields: Partial<Record<SimulationEndpoint, string[]>> = {
      Order: ['order_number'],
      Category: ['code'],
      Company: ['name'],
      Customer: ['email', 'first_name', 'last_name'],
      Product: ['sku', 'name'],
      Attribute: ['code', 'type'],
      'Inventory Source': ['code'],
      'Inventory Item': ['sku', 'source_code'],
    };
    const required = requiredFields[simulationEndpoint] ?? [];
    if (
      required.some(
        (requiredField) =>
          typeof entityBody[requiredField] !== 'string' ||
          !(entityBody[requiredField] as string).trim()
      ) ||
      (simulationEndpoint === 'Product' &&
        (typeof entityBody.price !== 'number' ||
          !Number.isFinite(entityBody.price))) ||
      (simulationEndpoint === 'Inventory Source' &&
        typeof entityBody.enabled !== 'boolean') ||
      (simulationEndpoint === 'Order' &&
        (typeof entityBody.status !== 'string' ||
          !KNOWN_STATUSES.includes(entityBody.status)))
    ) {
      throw new CustomError(400, `Invalid ${simulationEndpoint} body`);
    }

    const result = await getDabusClient().updateEntity(
      simulationEndpoint,
      identifier,
      entityBody,
      query
    );
    const failed = result.status >= 400;
    response.status(result.status === 204 ? 200 : result.status).json({
      status: result.status,
      endpoint,
      command,
      identifier,
      outcome: failed ? 'failed' : 'updated',
      message: failed
        ? getUpstreamMessage(result.body, result.status)
        : 'Dabus entity updated',
      updatedEntity: result.body,
    });
  } catch (error) {
    if (error instanceof CustomError) {
      fail(Number(error.statusCode), error.message);
      return;
    }
    logger.error(`Simulation failed: ${String(error)}`);
    if (input.method === 'POST' && isRecord(error)) {
      const body = isRecord(error.body) ? error.body : null;
      const status =
        typeof error.statusCode === 'number' &&
        error.statusCode >= 400 &&
        error.statusCode <= 599
          ? error.statusCode
          : 400;
      const message =
        typeof body?.message === 'string'
          ? body.message
          : error instanceof Error
            ? error.message
            : 'commercetools request failed';
      fail(status, message, body);
      return;
    }
    const details = getErrorDetails(error);
    fail(details.status, details.message);
  }
}

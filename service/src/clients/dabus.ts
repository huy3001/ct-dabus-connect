import {
  Configuration,
  AttributeRepositoryV1ApiFp,
  CategoryRepositoryV1ApiFp,
  CompanyRepositoryV1ApiFp,
  CustomerRepositoryV1ApiFp,
  OrderRepositoryV1ApiFp,
  ProductRepositoryV1ApiFp,
  Customer as DabusCustomer,
  InventorySourceItemRepositoryV1Api,
  InventorySourceItemRepositoryV1ApiFp,
  InventorySourceRepositoryV1ApiFp,
  Order,
  OrderRepositoryV1Api,
  ProductRepositoryV1Api,
  ShipmentRepositoryV1Api,
} from '../generated/dabus-client';
import { logger } from '../utils/logger.utils';

interface DabusSettings {
  baseUrl: string;
  authUrl: string;
  clientId: string;
  clientSecret: string;
  scope?: string;
}

interface DabusTokenResponse {
  access_token: string;
  expires_in?: number;
}

const REQUEST_TIMEOUT_MS = 8000;
const TOKEN_EXPIRY_MARGIN_MS = 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getRepositoryItems(response: unknown, field: string): unknown[] {
  const body =
    isRecord(response) && field in response
      ? response
      : isRecord(response)
        ? response.data
        : response;
  const items = isRecord(body) ? body[field] : undefined;
  if (!Array.isArray(items)) {
    throw new DabusApiError(`Dabus response is missing a valid ${field} array`);
  }
  return items;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Missing or invalid ${field}`);
  }
  return value;
}

function isOrderStatus(value: unknown): value is Order.StatusEnum {
  return (
    typeof value === 'string' &&
    (Object.values(Order.StatusEnum) as string[]).includes(value)
  );
}

function mapOrderInput(body: Record<string, unknown>): Order {
  const customerBody = body.customer;
  if (!isRecord(customerBody)) {
    throw new Error('Missing or invalid customer');
  }

  const customer: DabusCustomer = {
    email: requiredString(customerBody.email, 'customer.email'),
    firstName: requiredString(customerBody.first_name, 'customer.first_name'),
    lastName: requiredString(customerBody.last_name, 'customer.last_name'),
    ...(typeof customerBody.identifier === 'string'
      ? { identifier: customerBody.identifier }
      : {}),
    ...(typeof customerBody.title === 'string'
      ? { title: customerBody.title }
      : {}),
    ...(typeof customerBody.gender === 'number'
      ? { gender: customerBody.gender as DabusCustomer.GenderEnum }
      : {}),
    ...(typeof customerBody.dob === 'string' ? { dob: customerBody.dob } : {}),
  };
  const status = isOrderStatus(body.status) ? body.status : undefined;

  return {
    orderNumber: requiredString(body.order_number, 'order_number'),
    customer,
    ...(typeof body.order_origin === 'string'
      ? { orderOrigin: body.order_origin }
      : {}),
    ...(status ? { status } : {}),
    ...(typeof body.total === 'number' ? { total: body.total } : {}),
    ...(typeof body.currency === 'string' ? { currency: body.currency } : {}),
    ...(typeof body.contact_email === 'string'
      ? { contactEmail: body.contact_email }
      : {}),
  };
}

function validateUrl(value: string | undefined, name: string): string {
  if (!value) throw new Error(`Missing ${name}`);
  const url = new URL(value);
  const loopback = ['127.0.0.1', 'localhost', 'host.docker.internal'].includes(
    url.hostname
  );
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      `${name} must be an HTTPS URL without credentials, query, or fragment`
    );
  }
  return url.toString().replace(/\/$/, '');
}

function readDabusSettings(
  env: Record<string, string | undefined> = process.env
): DabusSettings {
  const clientId = env.DABUS_CLIENT_ID;
  const clientSecret = env.DABUS_CLIENT_SECRET;
  const authUrl = env.DABUS_AUTH_URL;
  if (!clientId || !clientSecret || !authUrl) {
    throw new Error(
      'Missing Dabus client configuration: DABUS_CLIENT_ID, DABUS_CLIENT_SECRET and DABUS_AUTH_URL are required'
    );
  }
  return {
    baseUrl: validateUrl(env.DABUS_BASE_URL, 'DABUS_BASE_URL'),
    authUrl:
      authUrl === 'local-bypass'
        ? authUrl
        : validateUrl(authUrl, 'DABUS_AUTH_URL'),
    clientId,
    clientSecret,
    scope: env.DABUS_SCOPE?.trim() || undefined,
  };
}

function isTokenResponse(value: unknown): value is DabusTokenResponse {
  return (
    isRecord(value) &&
    typeof value.access_token === 'string' &&
    value.access_token.length > 0 &&
    (value.expires_in === undefined || typeof value.expires_in === 'number')
  );
}

const toSnakeCase = (key: string) =>
  key.replace(/[A-Z]/g, (character) => `_${character.toLowerCase()}`);
const toCamelCase = (key: string) =>
  key.replace(/_([a-z0-9])/g, (_match, character: string) =>
    character.toUpperCase()
  );

function convertKeys(
  value: unknown,
  convert: (key: string) => string
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => convertKeys(item, convert));
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        convert(key),
        convertKeys(item, convert),
      ])
    );
  }
  return value;
}

export class DabusApiError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = 'DabusApiError';
  }
}

export class DabusJobsClient {
  private token?: { value: string; expiresAt: number };
  private readonly productsApi: ProductRepositoryV1Api;
  private readonly inventoryApi: InventorySourceItemRepositoryV1Api;
  private readonly ordersApi: OrderRepositoryV1Api;
  private readonly shipmentsApi: ShipmentRepositoryV1Api;

  constructor(
    private readonly settings: DabusSettings,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    const fetcher = this.createFetch();
    const configuration = new Configuration({ basePath: settings.baseUrl });
    this.productsApi = new ProductRepositoryV1Api(
      configuration,
      settings.baseUrl,
      fetcher as never
    );
    this.inventoryApi = new InventorySourceItemRepositoryV1Api(
      configuration,
      settings.baseUrl,
      fetcher as never
    );
    this.ordersApi = new OrderRepositoryV1Api(
      configuration,
      settings.baseUrl,
      fetcher as never
    );
    this.shipmentsApi = new ShipmentRepositoryV1Api(
      configuration,
      settings.baseUrl,
      fetcher as never
    );
  }

  private createFetch(convertResponse = true): typeof fetch {
    return async (input, init) => {
      const token = await this.accessToken();
      const body =
        typeof init?.body === 'string'
          ? JSON.stringify(convertKeys(JSON.parse(init.body), toSnakeCase))
          : init?.body;
      let response: Response;
      try {
        response = await this.fetchImpl(input, {
          ...init,
          body,
          headers: {
            ...(init?.headers as Record<string, string> | undefined),
            ...(token && { authorization: `Bearer ${token}` }),
          },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          redirect: 'error',
        });
      } catch (error) {
        throw new DabusApiError(`Dabus request failed: ${String(error)}`);
      }
      if (!response.ok || !convertResponse) return response;
      const text = await response.text();
      const converted = text
        ? JSON.stringify(convertKeys(JSON.parse(text), toCamelCase))
        : '{}';
      return new Response(converted, {
        status: response.status,
        headers: { 'content-type': 'application/json' },
      });
    };
  }

  private async accessToken(): Promise<string> {
    if (this.settings.authUrl === 'local-bypass') {
      logger.warn('DABUS_AUTH_URL is local-bypass; skipping Dabus OAuth2');
      return '';
    }
    if (this.token && this.token.expiresAt > Date.now()) {
      return this.token.value;
    }

    const body = new URLSearchParams({ grant_type: 'client_credentials' });
    if (this.settings.scope) body.set('scope', this.settings.scope);
    let response: Response;
    try {
      response = await this.fetchImpl(this.settings.authUrl, {
        method: 'POST',
        headers: {
          authorization: `Basic ${Buffer.from(
            `${this.settings.clientId}:${this.settings.clientSecret}`
          ).toString('base64')}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        redirect: 'error',
      });
    } catch (error) {
      throw new DabusApiError(`Dabus token request failed: ${String(error)}`);
    }
    if (!response.ok) {
      throw new DabusApiError(
        `Dabus token request failed: ${response.status}`,
        response.status
      );
    }
    const token: unknown = await response.json();
    if (!isTokenResponse(token)) {
      throw new DabusApiError('Dabus token response is invalid', 502);
    }
    const lifetimeMs = (token.expires_in ?? 300) * 1000;
    this.token = {
      value: token.access_token,
      expiresAt: Date.now() + Math.max(0, lifetimeMs - TOKEN_EXPIRY_MARGIN_MS),
    };
    return token.access_token;
  }

  private async call<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof DabusApiError) throw error;
      if (error instanceof Response) {
        throw new DabusApiError(
          `Dabus request failed: ${error.status}`,
          error.status
        );
      }
      throw error;
    }
  }

  async searchProducts(): Promise<unknown[]> {
    return this.call(async () =>
      getRepositoryItems(
        await this.productsApi.productRepositoryV1Search(
          undefined,
          undefined,
          1,
          10
        ),
        'products'
      )
    );
  }

  async searchInventoryItems(): Promise<unknown[]> {
    return this.call(async () =>
      getRepositoryItems(
        await this.inventoryApi.inventorySourceItemRepositoryV1Search(
          undefined,
          undefined,
          1,
          10
        ),
        'inventorySourceItems'
      )
    );
  }

  async searchOrders(): Promise<unknown[]> {
    return this.call(async () =>
      getRepositoryItems(
        await this.ordersApi.orderRepositoryV1Search(
          undefined,
          undefined,
          1,
          10
        ),
        'orders'
      )
    );
  }

  async searchShipments(): Promise<unknown[]> {
    return this.call(async () =>
      getRepositoryItems(
        await this.shipmentsApi.shipmentRepositoryV1Search(
          undefined,
          undefined,
          1,
          10
        ),
        'shipments'
      )
    );
  }

  async updateEntity(
    endpoint:
      | 'Order'
      | 'Category'
      | 'Company'
      | 'Customer'
      | 'Product'
      | 'Attribute'
      | 'Inventory Source'
      | 'Inventory Item',
    identifier: string,
    body: Record<string, unknown>,
    query: Record<string, string>
  ): Promise<{ status: number; body: unknown }> {
    const configuration = new Configuration({
      basePath: this.settings.baseUrl,
    });
    const options = { query };
    const stringField = (field: string): string => {
      const value = body[field];
      if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`Missing or invalid ${field}`);
      }
      return value;
    };
    return this.runWrite(async (fetcher) => {
      switch (endpoint) {
        case 'Attribute': {
          const optionsList = body.options ?? [];
          if (
            !Array.isArray(optionsList) ||
            optionsList.some(
              (option: unknown) =>
                !isRecord(option) ||
                typeof option.value !== 'string' ||
                typeof option.label !== 'string'
            )
          )
            throw new Error('Invalid attribute options');
          const attributeOptions = optionsList.map(
            (option: { value: string; label: string }) => ({
              value: option.value,
              label: option.label,
            })
          );
          return AttributeRepositoryV1ApiFp(
            configuration
          ).attributeRepositoryV1Update(
            {
              ...body,
              type: stringField('type'),
              code: stringField('code'),
              options: attributeOptions,
            },
            identifier,
            options
          )(fetcher, this.settings.baseUrl);
        }
        case 'Inventory Source':
          if (typeof body.enabled !== 'boolean')
            throw new Error('enabled must be a boolean');
          return InventorySourceRepositoryV1ApiFp(
            configuration
          ).inventorySourceRepositoryV1Update(
            { ...body, code: stringField('code'), enabled: body.enabled },
            identifier,
            options
          )(fetcher, this.settings.baseUrl);
        case 'Inventory Item':
          return InventorySourceItemRepositoryV1ApiFp(
            configuration
          ).inventorySourceItemRepositoryV1Update(
            {
              ...body,
              sku: stringField('sku'),
              sourceCode: stringField('source_code'),
            },
            stringField('source_code'),
            identifier,
            options
          )(fetcher, this.settings.baseUrl);
        case 'Order':
          return OrderRepositoryV1ApiFp(configuration).orderRepositoryV1Update(
            mapOrderInput({ ...body, order_number: identifier }),
            identifier,
            options
          )(fetcher, this.settings.baseUrl);
        case 'Category':
          return CategoryRepositoryV1ApiFp(
            configuration
          ).categoryRepositoryV1Update(
            { ...body, code: stringField('code') },
            identifier,
            options
          )(fetcher, this.settings.baseUrl);
        case 'Company':
          return CompanyRepositoryV1ApiFp(
            configuration
          ).companyRepositoryV1Update(
            { ...body, name: stringField('name') },
            identifier,
            options
          )(fetcher, this.settings.baseUrl);
        case 'Customer':
          return CustomerRepositoryV1ApiFp(
            configuration
          ).customerRepositoryV1Update(
            {
              ...body,
              email: stringField('email'),
              firstName: stringField('first_name'),
              lastName: stringField('last_name'),
            },
            identifier,
            options
          )(fetcher, this.settings.baseUrl);
        case 'Product':
          if (typeof body.price !== 'number' || !Number.isFinite(body.price)) {
            throw new Error('Missing or invalid price');
          }
          return ProductRepositoryV1ApiFp(
            configuration
          ).productRepositoryV1Update(
            {
              ...body,
              sku: stringField('sku'),
              name: stringField('name'),
              price: body.price,
            },
            identifier,
            options
          )(fetcher, this.settings.baseUrl);
      }
    });
  }

  async createEntity(
    endpoint: 'Order' | 'Company' | 'Customer' | 'Product',
    body: Record<string, unknown>,
    query: Record<string, string>
  ): Promise<{ status: number; body: unknown }> {
    const configuration = new Configuration({
      basePath: this.settings.baseUrl,
    });
    const options = { query };
    const stringField = (field: string): string => {
      const value = body[field];
      if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`Missing or invalid ${field}`);
      }
      return value;
    };
    return this.runWrite((fetcher) => {
      switch (endpoint) {
        case 'Order':
          return OrderRepositoryV1ApiFp(configuration).orderRepositoryV1Create(
            mapOrderInput(body),
            options
          )(fetcher, this.settings.baseUrl);
        case 'Company':
          return CompanyRepositoryV1ApiFp(
            configuration
          ).companyRepositoryV1Create(
            { ...body, name: stringField('name') },
            options
          )(fetcher, this.settings.baseUrl);
        case 'Customer':
          return CustomerRepositoryV1ApiFp(
            configuration
          ).customerRepositoryV1Create(
            {
              ...body,
              email: stringField('email'),
              firstName: stringField('first_name'),
              lastName: stringField('last_name'),
            },
            options
          )(fetcher, this.settings.baseUrl);
        case 'Product':
          if (typeof body.price !== 'number' || !Number.isFinite(body.price)) {
            throw new Error('Missing or invalid price');
          }
          return ProductRepositoryV1ApiFp(
            configuration
          ).productRepositoryV1Create(
            {
              ...body,
              sku: stringField('sku'),
              name: stringField('name'),
              price: body.price,
            },
            options
          )(fetcher, this.settings.baseUrl);
      }
    });
  }

  private async runWrite(
    operation: (fetcher: typeof fetch) => Promise<unknown>
  ): Promise<{ status: number; body: unknown }> {
    let status = 0;
    const authenticatedFetch = this.createFetch(false);
    const captureFetch: typeof fetch = async (input, init) => {
      const result = await authenticatedFetch(input, init);
      status = result.status;
      return result.status === 204
        ? new Response('{}', { status: 200 })
        : result;
    };
    try {
      const body = await operation(captureFetch);
      return { status, body };
    } catch (error) {
      if (!(error instanceof Response)) throw error;
      const text = await error.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        // Non-JSON upstream responses are displayed as text.
      }
      return { status: error.status, body };
    }
  }
}

let client: DabusJobsClient | undefined;

export function getDabusClient(): DabusJobsClient {
  client ??= new DabusJobsClient(readDabusSettings());
  return client;
}

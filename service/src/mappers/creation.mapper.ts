import type {
  CompanyDraft,
  CustomerDraft,
  OrderImportDraft,
  ProductDraft,
  ProductTypeResourceIdentifier,
} from '@commercetools/platform-sdk';
import CustomError from '../errors/custom.error';
import { slugify } from './category.mapper';

type Input = Record<string, unknown>;

const required = (body: Input, field: string): string => {
  const value = body[field];
  if (typeof value !== 'string' || !value.trim())
    throw new CustomError(400, `${field} is required`);
  return value.trim();
};

const money = (body: Input, field: string) => {
  const input = body[field] ?? 0;
  const amount = typeof input === 'number' ? input : Number(input);
  if (
    (typeof input !== 'string' && typeof input !== 'number') ||
    (typeof input === 'string' && !input.trim()) ||
    !Number.isFinite(amount) ||
    !Number.isSafeInteger(Math.round(amount * 100))
  ) {
    throw new CustomError(400, `${field} must be a valid amount`);
  }
  const currencyCode =
    body.currency === undefined ? 'USD' : required(body, 'currency');
  if (!/^[A-Z]{3}$/.test(currencyCode))
    throw new CustomError(
      400,
      'currency must be a three-letter uppercase code'
    );
  return { currencyCode, centAmount: Math.round(amount * 100) };
};

export function mapDabusCompanyToCtDraft(body: Input): CompanyDraft {
  const key = slugify(required(body, 'identifier')).slice(0, 256);
  if (!key) throw new CustomError(400, 'identifier must produce a valid key');
  return {
    unitType: 'Company',
    key,
    name: required(body, 'name'),
    contactEmail: required(body, 'email'),
  };
}

export function mapDabusCustomerToCtDraft(body: Input): CustomerDraft {
  const password = body.identifier;
  if (typeof password !== 'string' || !password.trim())
    throw new CustomError(400, 'identifier is required');
  return {
    email: required(body, 'email'),
    firstName: required(body, 'first_name'),
    lastName: required(body, 'last_name'),
    password,
  };
}

export function mapDabusProductToCtDraft(
  body: Input,
  productType: ProductTypeResourceIdentifier,
  now: number
): ProductDraft {
  const sku = required(body, 'sku');
  const key = slugify(sku);
  if (!key) throw new CustomError(400, 'sku must produce a valid key');
  const name =
    typeof body.name === 'string' && body.name.trim() ? body.name.trim() : sku;
  const price = money(body, 'price');
  if (price.centAmount < 0)
    throw new CustomError(400, 'price cannot be negative');
  const suffix = now.toString(36);
  return {
    productType,
    name: { 'en-US': name },
    slug: { 'en-US': `${key.slice(0, 255 - suffix.length)}-${suffix}` },
    key,
    masterVariant: { sku, prices: [{ value: price }] },
  };
}

export function mapDabusOrderToCtDraft(body: Input): OrderImportDraft {
  const orderNumber = required(body, 'order_number');
  const totalPrice = money(body, 'total');
  const customer =
    typeof body.customer === 'object' &&
    body.customer !== null &&
    !Array.isArray(body.customer)
      ? (body.customer as Input)
      : {};
  const customerId =
    typeof customer.identifier === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      customer.identifier
    )
      ? customer.identifier
      : undefined;
  const status = body.status;
  const orderState =
    status === 'complete' || status === 'shipped'
      ? 'Complete'
      : status === 'canceled' || status === 'closed'
        ? 'Cancelled'
        : 'Open';
  return {
    orderNumber,
    totalPrice,
    orderState,
    origin: body.order_origin === 'Customer' ? 'Customer' : 'Merchant',
    ...(typeof customer.email === 'string' && customer.email.trim()
      ? { customerEmail: customer.email.trim() }
      : {}),
    ...(customerId ? { customerId } : {}),
    customLineItems: [
      {
        name: { 'en-US': 'Imported order total' },
        slug: 'imported-order-total',
        quantity: 1,
        money: totalPrice,
      },
    ],
    custom: {
      type: { typeId: 'type', key: 'dabus-order-sync-metadata' },
      fields: { lastUpdatedBy: 'dabus', dabusSyncStatus: 'SYNCED' },
    },
  };
}

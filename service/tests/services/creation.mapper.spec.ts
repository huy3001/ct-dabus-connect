import {
  mapDabusCompanyToCtDraft,
  mapDabusCustomerToCtDraft,
  mapDabusOrderToCtDraft,
  mapDabusProductToCtDraft,
} from '../../src/mappers/creation.mapper';

it('maps Company fields and normalizes its key', () => {
  expect(
    mapDabusCompanyToCtDraft({
      identifier: 'Acme Corp',
      name: 'Acme',
      email: 'a@example.com',
    })
  ).toEqual({
    unitType: 'Company',
    key: 'acme-corp',
    name: 'Acme',
    contactEmail: 'a@example.com',
  });
});

it('maps Customer fields and requires a password', () => {
  expect(
    mapDabusCustomerToCtDraft({
      identifier: 'example-password',
      email: 'j@example.com',
      first_name: 'Jane',
      last_name: 'Doe',
    })
  ).toEqual({
    password: 'example-password',
    email: 'j@example.com',
    firstName: 'Jane',
    lastName: 'Doe',
  });
  expect(() =>
    mapDabusCustomerToCtDraft({
      identifier: '',
      email: 'j@example.com',
      first_name: 'Jane',
      last_name: 'Doe',
    })
  ).toThrow('identifier is required');
});

it('maps a Product with a valid key, slug, product type and money', () => {
  expect(
    mapDabusProductToCtDraft(
      { sku: 'SKU-001', name: 'Sample', price: 99.95, currency: 'USD' },
      { typeId: 'product-type', id: 'id' },
      1000
    )
  ).toEqual({
    productType: { typeId: 'product-type', id: 'id' },
    name: { 'en-US': 'Sample' },
    key: 'sku-001',
    slug: { 'en-US': 'sku-001-rs' },
    masterVariant: {
      sku: 'SKU-001',
      prices: [{ value: { currencyCode: 'USD', centAmount: 9995 } }],
    },
  });
});

it.each([
  ['pending', 'Open'],
  ['processing', 'Open'],
  ['shipped', 'Complete'],
  ['complete', 'Complete'],
  ['closed', 'Cancelled'],
  ['canceled', 'Cancelled'],
  ['unknown', 'Open'],
])('maps %s order state', (status, orderState) => {
  const draft = mapDabusOrderToCtDraft({
    order_number: 'ORDER-1',
    status,
    total: 100,
    currency: 'USD',
    customer: { identifier: '', email: 'customer@example.com' },
  });
  expect(draft).toMatchObject({
    orderState,
    origin: 'Merchant',
    customerEmail: 'customer@example.com',
    totalPrice: { currencyCode: 'USD', centAmount: 10000 },
    customLineItems: [
      {
        name: { 'en-US': 'Imported order total' },
        money: { currencyCode: 'USD', centAmount: 10000 },
      },
    ],
    custom: { fields: { lastUpdatedBy: 'dabus', dabusSyncStatus: 'SYNCED' } },
  });
  expect(draft.customerId).toBeUndefined();
});

it('includes a UUID customer id and maps Customer origin', () => {
  const id = '123e4567-e89b-12d3-a456-426614174000';
  expect(
    mapDabusOrderToCtDraft({
      order_number: '1',
      order_origin: 'Customer',
      customer: { identifier: id },
    })
  ).toMatchObject({ customerId: id, origin: 'Customer' });
});

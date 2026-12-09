import {
  mapDabusAttributeToCtDraft,
  mapDabusInventoryItemToCtDraft,
  mapDabusInventorySourceToCtDraft,
} from '../../src/mappers/catalog-inventory.mapper';

it.each([
  ['text', 'text'],
  ['boolean', 'boolean'],
  ['integer', 'number'],
  ['float', 'number'],
  ['number', 'number'],
  ['date', 'date'],
  ['datetime', 'datetime'],
  ['unknown', 'text'],
])('maps %s attribute types', (input, expected) => {
  expect(
    mapDabusAttributeToCtDraft({ code: 'material', type: input })
  ).toMatchObject({
    name: 'material',
    label: { 'en-US': 'material' },
    type: { name: expected },
    isRequired: false,
    attributeConstraint: 'None',
    isSearchable: true,
    inputHint: 'SingleLine',
  });
});

it('maps enum options and rejects malformed options', () => {
  expect(
    mapDabusAttributeToCtDraft({
      code: 'color',
      type: 'select',
      label: 'Color',
      options: [{ value: 'blue', label: 'Blue' }],
    }).type
  ).toEqual({ name: 'enum', values: [{ key: 'blue', label: 'Blue' }] });
  expect(() =>
    mapDabusAttributeToCtDraft({ code: 'color', type: 'enum', options: [{}] })
  ).toThrow();
});

it('maps a source to an inventory supply channel and address', () => {
  expect(
    mapDabusInventorySourceToCtDraft({
      code: 'warehouse',
      name: 'Warehouse',
      description: 'Main',
      contact_name: 'Jane Van Doe',
      country_id: 'US',
      region_code: 'CA',
      city: 'LA',
      street: 'Main',
      postcode: '90001',
      email: 'a@example.com',
      phone: '123',
    })
  ).toEqual({
    key: 'warehouse',
    roles: ['InventorySupply'],
    name: { 'en-US': 'Warehouse' },
    description: { 'en-US': 'Main' },
    address: {
      country: 'US',
      firstName: 'Jane',
      lastName: 'Van Doe',
      state: 'CA',
      city: 'LA',
      streetName: 'Main',
      postalCode: '90001',
      email: 'a@example.com',
      phone: '123',
    },
  });
  expect(
    mapDabusInventorySourceToCtDraft({ code: 'warehouse' })
  ).not.toHaveProperty('address');
});

it.each(['warehouse', 'sku-warehouse'])(
  'normalizes inventory source %s',
  (source) => {
    expect(
      mapDabusInventoryItemToCtDraft(
        { sku: 'sku', source_code: source, quantity: 3.8 },
        ''
      )
    ).toEqual({
      sku: 'sku',
      key: 'sku-warehouse',
      quantityOnStock: 4,
      supplyChannel: { typeId: 'channel', key: 'warehouse' },
    });
  }
);

it('handles missing source, negative quantity and invalid quantities', () => {
  expect(
    mapDabusInventoryItemToCtDraft({ sku: 'sku', quantity: -2 }, '')
  ).toEqual({ sku: 'sku', quantityOnStock: 0 });
  expect(
    mapDabusInventoryItemToCtDraft({ sku: 'sku' }, 'warehouse')
  ).toMatchObject({ key: 'sku-warehouse' });
  expect(() =>
    mapDabusInventoryItemToCtDraft({ sku: 'sku', quantity: 'bad' }, '')
  ).toThrow('quantity');
});

import { mapDabusCategoryToCtDraft } from '../../src/mappers/category.mapper';

describe('mapDabusCategoryToCtDraft', () => {
  it('maps names, key, slug, parent key, and position hint', () => {
    expect(
      mapDabusCategoryToCtDraft({
        code: 'hats',
        name: 'Hats & Caps',
        parent_code: 'apparel',
        position: 12,
      })
    ).toEqual({
      key: 'hats',
      name: { 'en-US': 'Hats & Caps' },
      slug: { 'en-US': 'hats' },
      parent: { typeId: 'category', key: 'apparel' },
      orderHint: '0.12',
    });
  });

  it('uses the code as the name and a UUID parent id', () => {
    expect(
      mapDabusCategoryToCtDraft({
        code: 'caps',
        parent_code: '123e4567-e89b-12d3-a456-426614174000',
        position: 5,
      })
    ).toEqual({
      key: 'caps',
      name: { 'en-US': 'caps' },
      slug: { 'en-US': 'caps' },
      parent: {
        typeId: 'category',
        id: '123e4567-e89b-12d3-a456-426614174000',
      },
      orderHint: '0.5',
    });
  });

  it('omits empty parent and zero position', () => {
    expect(
      mapDabusCategoryToCtDraft({
        code: 'hats',
        parent_code: null,
        position: 0,
      })
    ).not.toHaveProperty('orderHint');
  });

  it.each([
    [{ code: '' }, 'Category code is required'],
    [{ code: 'x' }, 'Category code must produce a valid commercetools slug'],
    [
      { code: 'hats', position: -1 },
      'Category position must be a non-negative integer',
    ],
  ])('rejects invalid Category input', (input, message) => {
    expect(() => mapDabusCategoryToCtDraft(input)).toThrow(message);
  });
});

import type { CategoryDraft } from '@commercetools/platform-sdk';

type DabusCategory = Record<string, unknown>;

const isUuid = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value
  );

export const slugify = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 256);

const toOrderHint = (position: unknown): string | undefined => {
  if (position === undefined || position === null || position === 0) {
    return undefined;
  }
  if (
    typeof position !== 'number' ||
    !Number.isInteger(position) ||
    position < 0
  ) {
    throw new Error('Category position must be a non-negative integer');
  }
  const decimalDigits = String(position).replace(/0+$/, '');
  return decimalDigits ? `0.${decimalDigits}` : undefined;
};

export const mapDabusCategoryToCtDraft = (
  category: DabusCategory
): CategoryDraft => {
  const code = typeof category.code === 'string' ? category.code.trim() : '';
  if (!code) throw new Error('Category code is required');

  const name =
    typeof category.name === 'string' && category.name.trim()
      ? category.name.trim()
      : code;
  const slug = slugify(code);
  if (slug.length < 2) {
    throw new Error('Category code must produce a valid commercetools slug');
  }

  const parentCode =
    typeof category.parent_code === 'string'
      ? category.parent_code.trim()
      : '';
  if (
    category.parent_code !== undefined &&
    category.parent_code !== null &&
    typeof category.parent_code !== 'string'
  ) {
    throw new Error('Category parent_code must be a string or null');
  }

  return {
    key: code,
    name: { 'en-US': name },
    slug: { 'en-US': slug },
    ...(parentCode
      ? {
          parent: isUuid(parentCode)
            ? { typeId: 'category' as const, id: parentCode }
            : { typeId: 'category' as const, key: parentCode },
        }
      : {}),
    ...(toOrderHint(category.position)
      ? { orderHint: toOrderHint(category.position) }
      : {}),
  };
};

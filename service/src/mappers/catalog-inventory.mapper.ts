import type {
  AttributeDefinitionDraft,
  AttributeType,
  ChannelDraft,
  InventoryEntryDraft,
} from '@commercetools/platform-sdk';
import CustomError from '../errors/custom.error';

type Input = Record<string, unknown>;

const required = (body: Input, field: string): string => {
  const value = body[field];
  if (typeof value !== 'string' || !value.trim())
    throw new CustomError(400, `${field} is required`);
  return value.trim();
};

const optional = (body: Input, field: string): string | undefined => {
  const value = body[field];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string')
    throw new CustomError(400, `${field} must be a string`);
  return value;
};

export function mapDabusAttributeToCtDraft(
  body: Input
): AttributeDefinitionDraft {
  const code = required(body, 'code');
  const name = code.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 256);
  if (name.length < 2)
    throw new CustomError(
      400,
      'Attribute code must produce a name of at least two characters'
    );
  let type: AttributeType;
  switch (body.type) {
    case 'boolean':
      type = { name: 'boolean' };
      break;
    case 'number':
    case 'integer':
    case 'float':
      type = { name: 'number' };
      break;
    case 'date':
      type = { name: 'date' };
      break;
    case 'datetime':
      type = { name: 'datetime' };
      break;
    case 'select':
    case 'enum': {
      const options = body.options ?? [];
      if (!Array.isArray(options))
        throw new CustomError(400, 'options must be an array');
      const values = options.map((option: unknown) => {
        if (
          typeof option !== 'object' ||
          option === null ||
          Array.isArray(option)
        )
          throw new CustomError(
            400,
            'Each option must contain a value and label'
          );
        const item = option as Input;
        return { key: required(item, 'value'), label: required(item, 'label') };
      });
      type = { name: 'enum', values };
      break;
    }
    default:
      type = { name: 'text' };
  }
  return {
    name,
    label: { 'en-US': optional(body, 'label') || code },
    type,
    inputHint: 'SingleLine',
    isRequired: false,
    attributeConstraint: 'None',
    isSearchable: true,
  };
}

export function mapDabusInventorySourceToCtDraft(body: Input): ChannelDraft {
  const code = required(body, 'code');
  const country = optional(body, 'country_id');
  const contact = optional(body, 'contact_name')?.trim();
  const [firstName, ...last] = contact ? contact.split(/\s+/) : [];
  const description = optional(body, 'description');
  return {
    key: code,
    roles: ['InventorySupply'],
    name: { 'en-US': optional(body, 'name') || code },
    ...(description ? { description: { 'en-US': description } } : {}),
    ...(country
      ? {
          address: {
            country,
            ...(firstName ? { firstName } : {}),
            ...(last.length ? { lastName: last.join(' ') } : {}),
            ...(optional(body, 'region_code')
              ? { state: optional(body, 'region_code') }
              : {}),
            ...(optional(body, 'city') ? { city: optional(body, 'city') } : {}),
            ...(optional(body, 'street')
              ? { streetName: optional(body, 'street') }
              : {}),
            ...(optional(body, 'postcode')
              ? { postalCode: optional(body, 'postcode') }
              : {}),
            ...(optional(body, 'email')
              ? { email: optional(body, 'email') }
              : {}),
            ...(optional(body, 'phone')
              ? { phone: optional(body, 'phone') }
              : {}),
          },
        }
      : {}),
  };
}

export function mapDabusInventoryItemToCtDraft(
  body: Input,
  identifier: string
): InventoryEntryDraft {
  const sku = required(body, 'sku');
  const rawSource = (optional(body, 'source_code') || identifier).trim();
  const channelKey = rawSource.startsWith(`${sku}-`)
    ? rawSource.slice(sku.length + 1)
    : rawSource;
  if (rawSource && !channelKey)
    throw new CustomError(400, 'source_code must identify a channel');
  const input = body.quantity ?? 0;
  const quantity =
    typeof input === 'number' || (typeof input === 'string' && input.trim())
      ? Number(input)
      : NaN;
  if (!Number.isFinite(quantity) || !Number.isSafeInteger(Math.round(quantity)))
    throw new CustomError(400, 'quantity must be a valid number');
  return {
    sku,
    quantityOnStock: Math.max(0, Math.round(quantity)),
    ...(rawSource
      ? {
          key: rawSource.startsWith(`${sku}-`)
            ? rawSource
            : `${sku}-${rawSource}`,
          supplyChannel: { typeId: 'channel', key: channelKey },
        }
      : {}),
  };
}

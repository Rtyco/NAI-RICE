const GEMINI_ALLOWED_KEYS = new Set([
  'type',
  'format',
  'description',
  'nullable',
  'enum',
  'maxItems',
  'minItems',
  'properties',
  'required',
  'items',
  'minimum',
  'maximum',
  'anyOf',
]);

const GEMINI_TYPE_MAP: Record<string, string> = {
  string: 'STRING',
  number: 'NUMBER',
  integer: 'INTEGER',
  boolean: 'BOOLEAN',
  array: 'ARRAY',
  object: 'OBJECT',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Google Gemini API / Vertex AI REST Protobuf Schema 규격으로 변환한다.
 * - `type`은 배열(`['string', 'null']`)을 허용하지 않으므로 단일 대문자 문자열 + `nullable: true`로 변환한다.
 * - Protobuf에 없는 JSON Schema 키워드(`additionalProperties`, `default`, `multipleOf` 등)를 제거한다.
 */
export function toGeminiSchema(schema: unknown): Record<string, unknown> {
  if (!isPlainObject(schema)) return { type: 'OBJECT', properties: {} };
  const out: Record<string, unknown> = {};

  let rawType = schema.type;
  let isNullable = schema.nullable === true;
  if (Array.isArray(rawType)) {
    const types = rawType.map((item) => String(item).toLowerCase());
    if (types.includes('null')) isNullable = true;
    const primary = types.find((item) => item !== 'null');
    rawType = primary ?? 'string';
  }
  if (typeof rawType === 'string') {
    const mapped = GEMINI_TYPE_MAP[rawType.toLowerCase()];
    if (mapped) out.type = mapped;
  }
  if (isNullable) out.nullable = true;

  for (const [key, value] of Object.entries(schema)) {
    if (key === 'type' || key === 'nullable') continue;
    if (!GEMINI_ALLOWED_KEYS.has(key) || value === undefined) continue;

    if (key === 'properties' && isPlainObject(value)) {
      const props: Record<string, unknown> = {};
      for (const [propName, propSchema] of Object.entries(value)) {
        props[propName] = toGeminiSchema(propSchema);
      }
      out.properties = props;
    } else if (key === 'items') {
      out.items = toGeminiSchema(value);
    } else if (key === 'anyOf' && Array.isArray(value)) {
      out.anyOf = value.map((branch) => toGeminiSchema(branch));
    } else if (key === 'required' && Array.isArray(value)) {
      const clean = value.map(String).filter(Boolean);
      if (clean.length > 0) out.required = clean;
    } else if (key === 'enum' && Array.isArray(value)) {
      out.enum = value.map(String);
    } else {
      out[key] = value;
    }
  }

  if (out.type === 'OBJECT' && !out.properties) {
    out.properties = {};
  }
  return out;
}

/**
 * Anthropic Messages API `input_schema` (JSON Schema Draft 2020-12) 규격으로 변환한다.
 * - 비표준 `nullable` 키워드를 제거한다.
 * - `type: ['T', 'null']` 배열은 엄격한 검증기도 통과하는 `anyOf` 형태로 변환한다.
 */
export function toAnthropicSchema(schema: unknown): Record<string, unknown> {
  if (!isPlainObject(schema)) return { type: 'object', properties: {} };

  if (Array.isArray(schema.type)) {
    const types = schema.type.map((item) => String(item).toLowerCase());
    const hasNull = types.includes('null');
    const nonNull = types.filter((item) => item !== 'null');
    if (hasNull && nonNull.length === 1) {
      const rest: Record<string, unknown> = { type: nonNull[0] };
      for (const [k, v] of Object.entries(schema)) {
        if (k !== 'type' && k !== 'nullable' && k !== 'description') rest[k] = v;
      }
      const primary = toAnthropicSchema(rest);
      return {
        anyOf: [primary, { type: 'null' }],
        ...(typeof schema.description === 'string' ? { description: schema.description } : {}),
      };
    }
  }

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'nullable' || value === undefined) continue;
    if (key === 'properties' && isPlainObject(value)) {
      const props: Record<string, unknown> = {};
      for (const [propName, propSchema] of Object.entries(value)) {
        props[propName] = toAnthropicSchema(propSchema);
      }
      out.properties = props;
    } else if (key === 'items') {
      out.items = toAnthropicSchema(value);
    } else if (key === 'anyOf' && Array.isArray(value)) {
      out.anyOf = value.map((branch) => toAnthropicSchema(branch));
    } else {
      out[key] = value;
    }
  }

  if (out.type === 'object' && !out.properties) {
    out.properties = {};
  }
  return out;
}

/**
 * OpenAI 호환(OpenAI · OpenRouter · DeepSeek · Ollama · LM Studio) `parameters` 규격으로 변환한다.
 */
export function toOpenAiSchema(schema: unknown): Record<string, unknown> {
  if (!isPlainObject(schema)) return { type: 'object', properties: {} };
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(schema)) {
    if (key === 'nullable' || value === undefined) continue;
    if (key === 'properties' && isPlainObject(value)) {
      const props: Record<string, unknown> = {};
      for (const [propName, propSchema] of Object.entries(value)) {
        props[propName] = toOpenAiSchema(propSchema);
      }
      out.properties = props;
    } else if (key === 'items') {
      out.items = toOpenAiSchema(value);
    } else if (key === 'anyOf' && Array.isArray(value)) {
      out.anyOf = value.map((branch) => toOpenAiSchema(branch));
    } else {
      out[key] = value;
    }
  }

  if (out.type === 'object' && !out.properties) {
    out.properties = {};
  }
  return out;
}

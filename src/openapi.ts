const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
const json = (schema: object, example?: unknown) => ({ content: { 'application/json': { schema, ...(example ? { example } : {}) } } });
const err = (description: string) => ({ description, ...json(ref('Error')) });
const common = { 401: err('Missing or wrong API key') };
const write = { ...common, 429: err('Too many write requests') };
const id = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };

export const sampleOrder = {
  customer: { name: 'Asha Verma', email: 'asha@example.com' },
  currency: 'INR',
  items: [{ product: 'Silk saree', quantity: 1, unitPrice: 899900 }, { product: 'Cotton kurta', quantity: 2, unitPrice: 149900 }],
};

export const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'Order API', version: '1.0.0',
    description: 'Simplified order management. Click **Authorize** and paste the API key. All prices are whole numbers in minor units: `149900` means INR 1,499.00.',
  },
  servers: [{ url: '/' }],
  security: [{ apiKey: [] }],
  paths: {
    '/v1/orders': {
      post: {
        summary: 'Create an order', tags: ['Orders'],
        parameters: [{ name: 'Idempotency-Key', in: 'header', required: false, description: 'Send the same key to retry safely. The second call returns the first order.', schema: { type: 'string', minLength: 8, maxLength: 200 } }],
        requestBody: { required: true, ...json(ref('CreateOrder'), sampleOrder) },
        responses: { 201: { description: 'Created', ...json(ref('Order')) }, 200: { description: 'Same Idempotency-Key and body as before: the original order', ...json(ref('Order')) }, 400: err('Invalid input'), 422: err('Idempotency-Key reused with a different body'), ...write },
      },
      get: {
        summary: 'List orders, newest first', tags: ['Orders'],
        parameters: [
          { name: 'status', in: 'query', schema: ref('Status') },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
          { name: 'cursor', in: 'query', description: '`nextCursor` from the previous page', schema: { type: 'string' } },
        ],
        responses: { 200: { description: 'A page of orders', ...json({ type: 'object', properties: { data: { type: 'array', items: ref('Order') }, nextCursor: { type: 'string', nullable: true } } }) }, 400: err('Invalid query'), ...common },
      },
    },
    '/v1/orders/{id}': {
      parameters: [id],
      get: { summary: 'Get one order', tags: ['Orders'], responses: { 200: { description: 'The order', ...json(ref('Order')) }, 404: err('No such order'), ...common } },
      patch: {
        summary: 'Update an order', tags: ['Orders'],
        description: 'Customer and items can change only while the order is pending. Status moves pending to paid to shipped.',
        requestBody: { required: true, ...json(ref('UpdateOrder'), { status: 'paid' }) },
        responses: { 200: { description: 'The updated order', ...json(ref('Order')) }, 400: err('Invalid input'), 404: err('No such order'), 409: err('Not allowed in the current status'), ...write },
      },
    },
    '/v1/orders/{id}/cancel': {
      parameters: [id],
      post: { summary: 'Cancel an order', tags: ['Orders'], description: 'Allowed while pending or paid. Repeating it is safe.', responses: { 200: { description: 'The cancelled order', ...json(ref('Order')) }, 404: err('No such order'), 409: err('Already shipped'), ...write } },
    },
    '/health': { get: { summary: 'Health check, including the database', tags: ['System'], security: [], responses: { 200: { description: 'Healthy' } } } },
  },
  components: {
    securitySchemes: { apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' } },
    schemas: {
      Status: { type: 'string', enum: ['pending', 'paid', 'shipped', 'cancelled'] },
      Customer: { type: 'object', required: ['name', 'email'], properties: { name: { type: 'string', maxLength: 120 }, email: { type: 'string', format: 'email' } } },
      Item: { type: 'object', required: ['product', 'quantity', 'unitPrice'], properties: { product: { type: 'string', maxLength: 200 }, quantity: { type: 'integer', minimum: 1, maximum: 10000 }, unitPrice: { type: 'integer', minimum: 0, description: 'Minor units (paise)' } } },
      CreateOrder: { type: 'object', required: ['customer', 'items'], additionalProperties: false, properties: { customer: ref('Customer'), currency: { type: 'string', pattern: '^[A-Z]{3}$', default: 'INR' }, items: { type: 'array', minItems: 1, maxItems: 100, items: ref('Item') } } },
      UpdateOrder: { type: 'object', minProperties: 1, additionalProperties: false, properties: { customer: ref('Customer'), items: { type: 'array', minItems: 1, maxItems: 100, items: ref('Item') }, status: { type: 'string', enum: ['paid', 'shipped'] } } },
      Order: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' }, customer: ref('Customer'), currency: { type: 'string' },
          items: { type: 'array', items: { allOf: [ref('Item'), { type: 'object', properties: { lineTotal: { type: 'integer' } } }] } },
          total: { type: 'integer', description: 'Worked out by the server' }, status: ref('Status'),
          createdAt: { type: 'string', format: 'date-time' }, updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      Error: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, details: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, message: { type: 'string' } } } } } } } },
    },
  },
};

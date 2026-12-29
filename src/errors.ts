// Every failure the API returns on purpose. The error handler turns these into JSON.
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
  }
}
export const notFound = (id: string) => new ApiError(404, 'ORDER_NOT_FOUND', `Order ${id} does not exist`);
export const conflict = (code: string, message: string) => new ApiError(409, code, message);

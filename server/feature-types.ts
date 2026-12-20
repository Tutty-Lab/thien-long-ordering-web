import type { VercelRequest, VercelResponse } from '../api/index.js';
export type Route = (req: VercelRequest, res: VercelResponse) => Promise<unknown>;
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export function found<T>(value: T): NonNullable<T> {
  if (value == null) throw new ApiError(404, 'Không tìm thấy dữ liệu');
  return value;
}

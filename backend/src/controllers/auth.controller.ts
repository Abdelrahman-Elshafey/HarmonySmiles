import type { Handler } from '../middlewares/handle.js';
import type { loginSchema } from '../middlewares/validators/login.validator.js';
import { loginService } from '../services/auth.service.js';

export const login: Handler<typeof loginSchema> = async ({ body }, _req, res) => {
  const result = await loginService(body);
  res.status(200).json(result);
};

import type { Handler } from '../middlewares/handle.js';
import type { loginSchema } from '../middlewares/validators/login.validator.js';
import { loginService } from '../services/auth.service.js';

export const login: Handler<typeof loginSchema> = async ({ body }, _req, res) => {
  const { token, admin } = await loginService(body);
  // Login keeps token and admin at the top level (the frontend reads data.token), not under data.
  res.status(200).json({ success: true, message: 'Logged in successfully', token, admin });
};

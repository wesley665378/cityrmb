import type { Request, Response } from 'express';
import {
  revokeConsumeService,
  RevokeConsumeError,
  type RevokeConsumeActor,
  type RevokeConsumeDeps,
} from '../services/revokeConsumeService';

export interface FinanceRevokeControllerDeps extends RevokeConsumeDeps {
  resolveUserByToken: (token: string) => Promise<RevokeConsumeActor | null>;
}

/**
 * POST /api/finance/revoke-consume 控制器
 * 负责鉴权解析（Bearer Token -> 服务端用户实体）、参数提取与统一响应/错误码映射。
 */
export function createRevokeConsumeHandler(deps: FinanceRevokeControllerDeps) {
  return async (req: Request, res: Response) => {
    try {
      const authHeader = req.headers['authorization'];
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({
          code: 401,
          success: false,
          message: '未登录或登录已过期，请重新登录后操作',
        });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({
          code: 401,
          success: false,
          message: '无效的认证凭证',
        });
      }

      const actor = await deps.resolveUserByToken(token);
      if (!actor) {
        return res.status(401).json({
          code: 401,
          success: false,
          message: '账号不存在或会话已失效',
        });
      }

      if (actor.userStatus === 'inactive') {
        return res.status(403).json({
          code: 403,
          success: false,
          message: '该账号已离职停用，无权执行操作',
        });
      }

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const billId = typeof body.billId === 'string' ? body.billId : '';
      const revokeReason = typeof body.revokeReason === 'string' ? body.revokeReason : '';

      const result = await revokeConsumeService(
        { billId, revokeReason, actor },
        deps
      );

      return res.status(200).json({
        code: 200,
        success: true,
        message: '撤销确权成功',
        data: result,
      });
    } catch (err: any) {
      if (err instanceof RevokeConsumeError) {
        return res.status(err.statusCode).json({
          code: err.statusCode,
          success: false,
          message: err.message,
        });
      }
      console.error('[POST /api/finance/revoke-consume] Unexpected error:', err);
      return res.status(500).json({
        code: 500,
        success: false,
        message: '撤销确权服务异常，事务已安全回滚，请稍后重试',
      });
    }
  };
}

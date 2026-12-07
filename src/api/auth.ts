import { apiClient, setAuthToken, unwrapApiEnvelope } from './client';
import { User } from '../../types';

export interface LoginResponse {
  user: User;
  token?: string;
  clientIp?: string;
}

export const loginWithApi = async (userId: string, password: string): Promise<LoginResponse> => {
  const raw = await apiClient.post<any>('/api/auth/login', { userId, password });
  const data = unwrapApiEnvelope<LoginResponse>(raw);
  if (!data?.token) {
    throw new Error('登录响应缺少 token，请联系管理员检查后端鉴权');
  }
  setAuthToken(data.token);
  return data;
};

export const fetchClientIp = async (): Promise<string> => {
  try {
    const raw = await apiClient.get<any>('/api/client-ip');
    const data = unwrapApiEnvelope<{ ip: string }>(raw);
    return data?.ip || '127.0.0.1';
  } catch {
    return '127.0.0.1';
  }
};

/**
 * 修改本人密码：默认不向服务端透传客户端 userId，由后端从当前登录 Token 解析操作主体。
 */
export const changeMyPasswordApi = async (
  newPassword: string,
  oldPassword?: string
): Promise<any> => {
  const raw = await apiClient.post<any>('/api/auth/change-password', {
    newPassword,
    oldPassword,
  });
  return unwrapApiEnvelope(raw);
};

/**
 * 密码修改封装：
 * - 修改本人密码默认使用 Token 用户（不透传任意表单 userId 防越权）；
 * - 管理员重置他人密码通过显式 options.isAdminReset 传目标 userId，最终权限校验强依赖后端鉴权（BE Auth）。
 */
export const changePasswordApi = async (
  userId: string,
  newPassword: string,
  oldPassword?: string,
  options?: { isAdminReset?: boolean }
): Promise<any> => {
  if (!options?.isAdminReset) {
    return changeMyPasswordApi(newPassword, oldPassword);
  }
  // 管理员改他人密码显式入口：权限与目标校验强依赖后端鉴权，前端不作安全兜底
  const raw = await apiClient.post<any>('/api/auth/change-password', {
    userId,
    id: userId,
    newPassword,
    oldPassword,
  });
  return unwrapApiEnvelope(raw);
};

export const fetchSessionUser = async (): Promise<User> => {
  const raw = await apiClient.get<any>('/api/auth/me');
  const data = unwrapApiEnvelope<any>(raw);
  const user = data?.user || (data?.id ? data : null) || raw?.user || raw?.data?.user || raw?.data;
  if (!user || !user.id) {
    throw new Error('获取会话用户失败');
  }
  return user as User;
};


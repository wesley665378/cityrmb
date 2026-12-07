import { apiClient, buildIdempotencyKey, unwrapApiEnvelope } from './client';
import { ValueCreationLog, AuditStatus, MiningResource, QuotaSnapshot, MineralLinkageMeta } from '../../types';

export interface AuditResponse {
  log: ValueCreationLog;
  resource?: MiningResource;
  mineral?: MiningResource;
  snapshot?: QuotaSnapshot;
  linkedLogs?: ValueCreationLog[];
  recalibratedLogs?: ValueCreationLog[];
  linkedCount?: number;
  skipReason?: string | null;
  meta?: MineralLinkageMeta;
  linkageMeta?: MineralLinkageMeta;
}

export const putAuditLog = async (
  logId: string,
  status: AuditStatus,
  extras?: { verifiedAmount?: number; auditNotes?: string; idempotencyKey?: string } | number,
): Promise<AuditResponse> => {
  const body: Record<string, unknown> = { logId, status };
  const opts = typeof extras === 'number' ? { verifiedAmount: extras } : extras;
  if (opts?.verifiedAmount != null && Number.isFinite(opts.verifiedAmount)) {
    body.verifiedAmount = Math.round(opts.verifiedAmount);
  }
  if (typeof opts?.auditNotes === 'string' && opts.auditNotes.trim()) {
    body.auditNotes = opts.auditNotes.trim();
  }
  const raw = await apiClient.put<any>('/api/audit', body, {
    idempotencyKey: opts?.idempotencyKey,
  });
  return unwrapApiEnvelope<AuditResponse>(raw);
};

export const auditLog = putAuditLog;

export interface BankStatementVerificationResult {
  success: boolean;
  summary: {
    total: number;
    matchedCount: number;
    conflictCount: number;
    exceptionCount: number;
  };
  matched: Array<{
    statementItem: { id: string; payeeName: string; amount: number; transactionTime: string; transactionId: string };
    matchedLog: ValueCreationLog;
  }>;
  conflicts: Array<{
    statementItem: { id: string; payeeName: string; amount: number; transactionTime: string; transactionId: string };
    candidates: ValueCreationLog[];
  }>;
  exceptions: Array<{
    statementItem: { id: string; payeeName: string; amount: number; transactionTime: string; transactionId: string };
    reason: string;
  }>;
}

export const verifyBankStatement = async (fileData?: string, filename?: string): Promise<BankStatementVerificationResult> => {
  const raw = await apiClient.post<any>('/api/audit/verify-statement', { fileData, filename });
  return unwrapApiEnvelope<BankStatementVerificationResult>(raw);
};

export const confirmStatementConflicts = async (
  confirmations: Array<{ logId: string; transactionId?: string }>,
  options?: { idempotencyKey?: string },
): Promise<{ success: boolean; updatedCount: number }> => {
  const raw = await apiClient.post<any>(
    '/api/audit/confirm-conflicts',
    { confirmations },
    { idempotencyKey: options?.idempotencyKey },
  );
  return unwrapApiEnvelope<any>(raw);
};

export interface RevokeConsumeResponse {
  log?: ValueCreationLog | null;
  resource?: MiningResource | null;
  mineral?: MiningResource | null;
  snapshot?: QuotaSnapshot | null;
  quota?: QuotaSnapshot | null;
  recalibratedLogs?: ValueCreationLog[];
  auditTrailId?: string | null;
  revokedAmount?: number;
  affectedMiningId?: string | null;
  affectedCollectorId?: string | null;
}

/**
 * 撤销已确权的动态消耗单据（前端仅传参，所有冲销与权重重算均由服务端事务完成；生产账务打 f:\hd\server）
 * 仅允许请求 POST /api/audit/revoke-consume（禁止请求 /api/finance/revoke-consume）。
 */
export const revokeConsumeAudit = async (
  billId: string,
  revokeReason: string,
  options?: { idempotencyKey?: string },
): Promise<RevokeConsumeResponse> => {
  const safeBillId = String(billId ?? '').trim();
  const safeReason = String(revokeReason ?? '').trim();
  if (!safeBillId) {
    throw new Error('缺少有效的目标单号，无法执行撤销确权');
  }
  if (safeReason.length < 3) {
    throw new Error('撤销原因至少填写 3 个字，请补充后再提交。');
  }

  const effectiveKey =
    typeof options?.idempotencyKey === 'string' && options.idempotencyKey.trim()
      ? options.idempotencyKey.trim()
      : buildIdempotencyKey('revoke-consume', safeBillId, 'revoke');

  const raw = await apiClient.post<any>(
    '/api/audit/revoke-consume',
    {
      billId: safeBillId,
      logId: safeBillId,
      revokeReason: safeReason,
    },
    { idempotencyKey: effectiveKey },
  );

  if (raw && typeof raw === 'object' && raw.success === false) {
    throw new Error(String(raw.message || raw.msg || raw.error || '撤销确权失败'));
  }

  const unwrapped = unwrapApiEnvelope<any>(raw);
  const src = unwrapped && typeof unwrapped === 'object' ? unwrapped : {};
  const top = raw && typeof raw === 'object' ? raw : {};

  const pick = <K extends keyof RevokeConsumeResponse>(key: K): RevokeConsumeResponse[K] | undefined => {
    if (src[key] !== undefined) return src[key];
    if (top[key] !== undefined) return top[key];
    return undefined;
  };

  const rawTrailId = pick('auditTrailId');
  const normalizedTrailId =
    rawTrailId !== null && rawTrailId !== undefined && String(rawTrailId).trim() !== ''
      ? String(rawTrailId).trim()
      : null;

  const rawRecalibrated = pick('recalibratedLogs');

  return {
    log: (pick('log') ?? null) as ValueCreationLog | null,
    resource: (pick('resource') ?? null) as MiningResource | null,
    mineral: (pick('mineral') ?? null) as MiningResource | null,
    snapshot: (pick('snapshot') ?? null) as QuotaSnapshot | null,
    quota: (pick('quota') ?? null) as QuotaSnapshot | null,
    recalibratedLogs: Array.isArray(rawRecalibrated) ? rawRecalibrated.filter(Boolean) : undefined,
    auditTrailId: normalizedTrailId,
    revokedAmount: typeof pick('revokedAmount') === 'number' ? pick('revokedAmount') : undefined,
    affectedMiningId: (pick('affectedMiningId') ?? null) as string | null,
    affectedCollectorId: (pick('affectedCollectorId') ?? null) as string | null,
  };
};



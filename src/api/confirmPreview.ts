import { apiClient, unwrapApiEnvelope } from './client';
import type { AuditStatus, ValueCreationLog } from '../../types';

export type ConfirmPreviewScene = 'dtcb_submit' | 'audit_confirm';

export interface ConfirmationPreviewMetrics {
  /** 采集人成本包（整数积分） */
  costPackage?: number | null;
  /** 历史欠账（整数积分） */
  historyDebt?: number | null;
  /** B2 权重（比例小数，禁止 roundMoney） */
  b2Weight?: number | null;
}

export interface ConfirmationPreviewData {
  /** 申报单号 */
  billNo: string;
  /** 分类/消耗类别 */
  category: string;
  /** 申报金额（积分，展示走 formatMoney） */
  amount: number;
  /** 确权/提交前指标快照 */
  before: ConfirmationPreviewMetrics;
  /** 确权/提交后指标快照 */
  after: ConfirmationPreviewMetrics;
  /** 后端返回的额外风险提示（可选） */
  riskNotice?: string;
}

export interface DtcbConfirmPreviewRequest {
  draftLog: Partial<ValueCreationLog>;
  kind?: 'normal' | 'fxdc';
  fallbackMeta?: {
    billNo?: string;
    category?: string;
    amount?: number;
  };
}

export interface AuditConfirmPreviewRequest {
  logId: string;
  status: AuditStatus;
  verifiedAmount?: number;
  auditNotes?: string;
  fallbackMeta?: {
    billNo?: string;
    category?: string;
    amount?: number;
  };
}

const isPreviewMockEnabled = (): boolean => {
  // 生产环境强制禁止 mock；仅非 PROD 且显式开启 VITE_CONFIRM_PREVIEW_MOCK=1 时启用本地试算模拟。
  if (import.meta.env.PROD) return false;
  return import.meta.env.VITE_CONFIRM_PREVIEW_MOCK === '1';
};

function toOptionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function normalizeMetrics(raw: any): ConfirmationPreviewMetrics {
  if (!raw || typeof raw !== 'object') return {};
  return {
    costPackage: toOptionalNumber(
      raw.costPackage ??
        raw.cost_package ??
        raw.collectorCostPackage ??
        raw.collector_cost_package ??
        raw.personalCostPackage
    ),
    historyDebt: toOptionalNumber(
      raw.historyDebt ??
        raw.history_debt ??
        raw.historicalDebt ??
        raw.historical_debt ??
        raw.debtPackage
    ),
    b2Weight: toOptionalNumber(raw.b2Weight ?? raw.b2_weight),
  };
}

function normalizePreviewResponse(
  raw: any,
  fallback?: { billNo?: string; category?: string; amount?: number }
): ConfirmationPreviewData {
  const data = unwrapApiEnvelope<any>(raw);
  if (!data || typeof data !== 'object') {
    throw new Error('试算接口未返回有效数据');
  }

  const billNo = String(
    data.billNo ?? data.bill_no ?? data.logId ?? data.log_id ?? data.id ?? fallback?.billNo ?? '—'
  );
  const category = String(
    data.category ?? data.costCategory ?? data.cost_category ?? data.type ?? fallback?.category ?? '—'
  );
  const amount =
    toOptionalNumber(data.amount ?? data.declaredAmount ?? data.declared_amount ?? data.dynamicCost) ??
    fallback?.amount ??
    0;

  const before = normalizeMetrics(data.before ?? data.current ?? data.beforeMetrics);
  const after = normalizeMetrics(data.after ?? data.projected ?? data.afterMetrics);
  const riskNotice =
    typeof data.riskNotice === 'string'
      ? data.riskNotice
      : typeof data.risk_notice === 'string'
        ? data.risk_notice
        : undefined;

  return {
    billNo,
    category,
    amount,
    before,
    after,
    riskNotice,
  };
}

function buildDevMockPreview(params: {
  billNo: string;
  category: string;
  amount: number;
  includeB2Weight: boolean;
}): ConfirmationPreviewData {
  const delta = Math.max(0, Math.round(params.amount || 0));
  const beforeCost = 12000;
  const beforeDebt = 4500;
  const afterCost = beforeCost + delta;
  const afterDebt = Math.max(0, beforeDebt - Math.round(delta * 0.2));

  return {
    billNo: params.billNo || 'PREVIEW',
    category: params.category || '动态消耗',
    amount: delta,
    before: {
      costPackage: beforeCost,
      historyDebt: beforeDebt,
      ...(params.includeB2Weight ? { b2Weight: 0.865 } : {}),
    },
    after: {
      costPackage: afterCost,
      historyDebt: afterDebt,
      ...(params.includeB2Weight ? { b2Weight: 0.8125 } : {}),
    },
  };
}

/**
 * 动态消耗 / FXDC 对冲提交前的只读确权影响试算（零写库）
 * 注：提交试算结果严禁缓存复用于确权环节。
 */
export async function fetchDtcbConfirmPreview(
  payload: DtcbConfirmPreviewRequest
): Promise<ConfirmationPreviewData> {
  const fallbackBillNo = payload.fallbackMeta?.billNo ?? payload.draftLog.id ?? '待生成';
  const fallbackCategory =
    payload.fallbackMeta?.category ??
    (payload.kind === 'fxdc'
      ? 'FXDC 非有效工时对冲'
      : payload.draftLog.costCategory === 'B' && payload.draftLog.valueConsumptionMode === 'B2'
        ? 'B2类消耗'
        : payload.draftLog.costCategory
          ? `${payload.draftLog.costCategory}类消耗`
          : String(payload.draftLog.type || '动态消耗'));
  const fallbackAmount =
    payload.fallbackMeta?.amount ??
    Number(payload.draftLog.dynamicCost ?? payload.draftLog.amount ?? 0);

  if (isPreviewMockEnabled()) {
    await new Promise((resolve) => setTimeout(resolve, 240));
    const isB2 =
      payload.draftLog.costCategory === 'B' && payload.draftLog.valueConsumptionMode === 'B2';
    return buildDevMockPreview({
      billNo: fallbackBillNo,
      category: fallbackCategory,
      amount: fallbackAmount,
      includeB2Weight: isB2,
    });
  }

  const response = await apiClient.post<any>('/api/dtcb/confirm-preview', {
    draftLog: payload.draftLog,
    kind: payload.kind ?? 'normal',
  });

  return normalizePreviewResponse(response, {
    billNo: fallbackBillNo,
    category: fallbackCategory,
    amount: fallbackAmount,
  });
}

/**
 * 价值确权单笔【确权】前的只读影响试算（每次实时请求，严禁缓存）
 */
export async function fetchAuditConfirmPreview(
  payload: AuditConfirmPreviewRequest
): Promise<ConfirmationPreviewData> {
  const fallbackBillNo = payload.fallbackMeta?.billNo ?? payload.logId;
  const fallbackCategory = payload.fallbackMeta?.category ?? '价值确权';
  const fallbackAmount = payload.fallbackMeta?.amount ?? payload.verifiedAmount ?? 0;

  if (isPreviewMockEnabled()) {
    await new Promise((resolve) => setTimeout(resolve, 240));
    return buildDevMockPreview({
      billNo: fallbackBillNo,
      category: fallbackCategory,
      amount: fallbackAmount,
      includeB2Weight: fallbackCategory.includes('B2'),
    });
  }

  const response = await apiClient.post<any>('/api/audit/confirm-preview', {
    logId: payload.logId,
    status: payload.status,
    ...(payload.verifiedAmount !== undefined ? { verifiedAmount: payload.verifiedAmount } : {}),
    ...(payload.auditNotes !== undefined ? { auditNotes: payload.auditNotes } : {}),
  });

  return normalizePreviewResponse(response, {
    billNo: fallbackBillNo,
    category: fallbackCategory,
    amount: fallbackAmount,
  });
}

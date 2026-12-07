import { apiClient, unwrapApiEnvelope } from './client';
import { MiningResource, MineralLinkageResponse, ValueCreationLog, RefineCategory } from '../types';
import { isVirtualDeductionMiningId } from '../utils/virtualDeduction';
import { getInitialRevenueCapacity, getInitialValueCapacity } from '../utils/miningCapacity';

export async function updateResource(id: string, resource: MiningResource): Promise<MiningResource | void> {
  const res = await apiClient.put<any>(`/api/resources/${encodeURIComponent(id)}`, resource);
  return unwrapApiEnvelope<MiningResource | void>(res);
}

export async function deleteMiningResource(id: string): Promise<void> {
  const res = await apiClient.delete<any>(`/api/resources/${encodeURIComponent(id)}`);
  return unwrapApiEnvelope<void>(res);
}

/**
 * 触发/补跑单项目服务端联动确权（POST /api/minerals/:miningId/linkage，自动携带 JWT）
 * 前端严禁本地重算 F.1 联动额度，仅合并并展示本接口返回的 linkedLogs / mineral / meta / skipReason。
 */
export async function triggerMineralLinkage(
  miningId: string,
  options?: { idempotencyKey?: string },
): Promise<MineralLinkageResponse> {
  const res = await apiClient.post<any>(
    `/api/minerals/${encodeURIComponent(miningId.trim())}/linkage`,
    undefined,
    { idempotencyKey: options?.idempotencyKey },
  );
  return unwrapApiEnvelope<MineralLinkageResponse>(res);
}

export interface MineralStatusResponse {
  miningId?: string;
  cWeight?: number;
  b2Weight?: number;
  mineral?: MiningResource & { cWeight?: number; b2Weight?: number };
  [key: string]: any;
}

export interface MineralWeightEntry {
  cWeight?: number;
  b2Weight?: number;
  mineral?: MiningResource & { cWeight?: number; b2Weight?: number };
}

export function isValidStatusMiningId(miningId?: string | null): boolean {
  const cleanId = String(miningId ?? '').trim();
  if (!cleanId) return false;
  if (
    cleanId === 'RESERVOIR' ||
    cleanId === '统筹池' ||
    cleanId === 'D_NON_MINING' ||
    cleanId === 'SYSTEM_DEDUCTION' ||
    isVirtualDeductionMiningId(cleanId)
  ) {
    return false;
  }
  return true;
}

/**
 * 读取单矿服务端状态（GET /api/minerals/:id/status），用于展示权威 C 权 / B2 权。
 * 兼容 cWeight / b2Weight 在顶层 data 或 data.mineral 上的返回结构。
 */
export async function fetchMineralStatus(miningId: string): Promise<{
  cWeight?: number;
  b2Weight?: number;
  mineral?: MiningResource & { cWeight?: number; b2Weight?: number };
  raw: MineralStatusResponse;
}> {
  const res = await apiClient.get<any>(`/api/minerals/${encodeURIComponent(miningId.trim())}/status`);
  const data = unwrapApiEnvelope<MineralStatusResponse>(res) || {};
  const rawC = data.cWeight ?? data.mineral?.cWeight;
  const rawB2 = data.b2Weight ?? data.mineral?.b2Weight;
  return {
    cWeight: typeof rawC === 'number' && Number.isFinite(rawC) ? rawC : (rawC !== undefined && rawC !== null && Number.isFinite(Number(rawC)) ? Number(rawC) : undefined),
    b2Weight: typeof rawB2 === 'number' && Number.isFinite(rawB2) ? rawB2 : (rawB2 !== undefined && rawB2 !== null && Number.isFinite(Number(rawB2)) ? Number(rawB2) : undefined),
    mineral: data.mineral,
    raw: data,
  };
}

/**
 * 对多个 miningId 去重并调用 GET /api/minerals/:id/status（同一矿只请求一次）。
 * 调用方传入的 fetchedIds 集合会在发请求前即登记，避免并发重复请求。
 */
export async function fetchMineralStatusesForIds(
  miningIds: Array<string | undefined | null>,
  fetchedIds: Set<string>,
): Promise<Record<string, MineralWeightEntry>> {
  const uniqueMissing: string[] = [];
  const seen = new Set<string>();
  for (const rawId of miningIds) {
    const cleanId = String(rawId ?? '').trim();
    if (!isValidStatusMiningId(cleanId)) continue;
    if (seen.has(cleanId) || fetchedIds.has(cleanId)) continue;
    seen.add(cleanId);
    fetchedIds.add(cleanId);
    uniqueMissing.push(cleanId);
  }

  if (uniqueMissing.length === 0) return {};

  const settled = await Promise.allSettled(
    uniqueMissing.map(async (id) => {
      const status = await fetchMineralStatus(id);
      return [id, { cWeight: status.cWeight, b2Weight: status.b2Weight, mineral: status.mineral }] as const;
    })
  );

  const result: Record<string, MineralWeightEntry> = {};
  for (const item of settled) {
    if (item.status === 'fulfilled') {
      const [id, entry] = item.value;
      result[id] = entry;
    }
  }
  return result;
}

/**
 * 列表与导出使用的只读权重及初限格式化：
 * - C 权、B2 权严格读取 GET /api/minerals/:id/status 返回的 cWeight / b2Weight，无则显示「—」；
 * - 收款行 B2 权固定显示「—」；
 * - 款初/款当、产初/产当仅读取矿山对象已有字段，禁止本地重算权重。
 */
export function formatMineralMirrorFields(
  log: ValueCreationLog | null | undefined,
  resources: MiningResource[],
  statusMap: Record<string, MineralWeightEntry>,
): {
  cWeightNum: number | undefined;
  cWeightValue: string;
  b2WeightValue: string;
  revLimitStr: string;
  valLimitCStr: string;
  valLimitB2Str: string;
} {
  if (!log) {
    return {
      cWeightNum: undefined,
      cWeightValue: '—',
      b2WeightValue: '—',
      revLimitStr: '—',
      valLimitCStr: '—',
      valLimitB2Str: '—',
    };
  }

  const miningId = String(log.miningId ?? '').trim();
  const statusEntry = miningId ? statusMap[miningId] : undefined;
  const cw = typeof statusEntry?.cWeight === 'number' && Number.isFinite(statusEntry.cWeight)
    ? statusEntry.cWeight
    : undefined;
  const bw = typeof statusEntry?.b2Weight === 'number' && Number.isFinite(statusEntry.b2Weight)
    ? statusEntry.b2Weight
    : undefined;

  const isRevenue =
    log.category === RefineCategory.Revenue ||
    (log.category as string) === 'Revenue' ||
    (log.category as string) === '收款';

  const cWeightValue = cw !== undefined ? cw.toFixed(4) : '—';
  const b2WeightValue = isRevenue ? '—' : (bw !== undefined ? bw.toFixed(4) : '—');

  const res = (resources || []).find((r) => r && r.id === miningId);
  if (!res) {
    return {
      cWeightNum: cw,
      cWeightValue,
      b2WeightValue,
      revLimitStr: '—',
      valLimitCStr: '—',
      valLimitB2Str: '—',
    };
  }

  const revInitial = getInitialRevenueCapacity(res);
  const valInitial = getInitialValueCapacity(res);
  const revCurrent =
    typeof statusEntry?.mineral?.revenueCapacity === 'number' && Number.isFinite(statusEntry.mineral.revenueCapacity)
      ? statusEntry.mineral.revenueCapacity
      : (typeof res.revenueCapacity === 'number' && Number.isFinite(res.revenueCapacity) ? res.revenueCapacity : revInitial);
  const valCurrent =
    typeof statusEntry?.mineral?.valueCapacity === 'number' && Number.isFinite(statusEntry.mineral.valueCapacity)
      ? statusEntry.mineral.valueCapacity
      : (typeof res.valueCapacity === 'number' && Number.isFinite(res.valueCapacity) ? res.valueCapacity : valInitial);

  const revLimitStr = `${Math.round(revInitial).toLocaleString()} / ${Math.round(revCurrent).toLocaleString()}`;
  const valLimitCStr = `${Math.round(valInitial).toLocaleString()} / ${Math.round(valCurrent).toLocaleString()}`;
  const valLimitB2Str = `${Math.round(valInitial).toLocaleString()} / ${Math.round(valCurrent).toLocaleString()}`;

  return {
    cWeightNum: cw,
    cWeightValue,
    b2WeightValue,
    revLimitStr,
    valLimitCStr,
    valLimitB2Str,
  };
}


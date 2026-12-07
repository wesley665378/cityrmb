import { apiClient, unwrapApiEnvelope } from './client';
import { isConfirmedOrApprovedDtcbStatus } from '../utils/dtcbLogs';
import {
  User,
  ValueCreationLog,
  InternalTransaction,
  MiningResource,
  AcceptanceRecord,
  CircuitBreaker,
  MeetingSample,
  QuotaSnapshot,
  SystemConfig
} from '../../types';

export interface WorkspaceDataResponse {
  managedUsers?: User[];
  logs?: ValueCreationLog[];
  dtcb?: ValueCreationLog[];
  transactions?: InternalTransaction[];
  miningResources?: MiningResource[];
  acceptanceRecords?: AcceptanceRecord[];
  circuitBreakers?: CircuitBreaker[];
  rdq?: CircuitBreaker[];
  meetingSamples?: MeetingSample[];
  valueEfficiencySnapshots?: any[];
  jzfp?: any[];
  fhctz?: any[];
  dividendPoolAdjustments?: any[];
  systemConfig?: SystemConfig;
  exportEnabled?: boolean;
}

export interface SyncWorkspacePayload {
  users?: User[];
  logs?: ValueCreationLog[];
  dtcb?: ValueCreationLog[];
  transactions?: InternalTransaction[];
  miningResources?: MiningResource[];
  valueEfficiencySnapshots?: any[];
  acceptanceRecords?: AcceptanceRecord[];
  jzfp?: any[];
  circuitBreakers?: CircuitBreaker[];
  rdq?: CircuitBreaker[];
  meetingSamples?: MeetingSample[];
  systemConfig?: SystemConfig;
  exportEnabled?: boolean;
}

export const fetchWorkspaceData = async (): Promise<WorkspaceDataResponse> => {
  const res = await apiClient.get<any>('/api/workspace');
  return unwrapApiEnvelope<WorkspaceDataResponse>(res);
};

const PROTECTED_EMPTY_TABLE_KEYS = [
  'dtcb',
  'settlementPayouts',
  'fhctz',
  'fhctzRecords',
  'jzfp',
  'zhjzpj',
] as const;

export const syncWorkspace = async (payload: SyncWorkspacePayload): Promise<{ success: boolean; error?: string }> => {
  const safePayload: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
  // 工作区同步禁止携带 dtcb、fhctz（防止 replaceAllDtcb 门禁 400 或篡改服务端只读统筹记录）
  delete safePayload.dtcb;
  delete safePayload.fhctz;
  delete safePayload.fhctzRecords;
  // 禁止空数组清表
  for (const key of PROTECTED_EMPTY_TABLE_KEYS) {
    if (safePayload[key] === undefined || (Array.isArray(safePayload[key]) && (safePayload[key] as unknown[]).length === 0)) {
      delete safePayload[key];
    }
  }
  const res = await apiClient.post<any>('/api/workspace/sync', safePayload);
  return unwrapApiEnvelope<{ success: boolean; error?: string }>(res);
};

export const fetchResourceStatus = async (miningId: string): Promise<{ resource: MiningResource; snapshot: QuotaSnapshot }> => {
  const res = await apiClient.get<any>(`/api/resource/${miningId}/status`);
  return unwrapApiEnvelope<{ resource: MiningResource; snapshot: QuotaSnapshot }>(res);
};

export interface PersistDtcbResponse {
  success?: boolean;
  workspaceVersion?: number;
}

export const persistDtcbLogs = async (dtcbLogs: ValueCreationLog[]): Promise<PersistDtcbResponse> => {
  const pendingOnly = (Array.isArray(dtcbLogs) ? dtcbLogs : []).filter(
    log => log && !isConfirmedOrApprovedDtcbStatus(log.status)
  );
  if (pendingOnly.length === 0) {
    throw new Error('动态消耗提报仅允许提交待确权新单，禁止提交已确权或入库单据');
  }
  const res = await apiClient.post<any>('/api/dtcb', { logs: pendingOnly });
  return unwrapApiEnvelope<PersistDtcbResponse>(res);
};

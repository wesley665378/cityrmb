import {
  User,
  ValueCreationLog,
  InternalTransaction,
  MiningResource,
  CircuitBreaker,
  SystemOperationLog,
  MeetingSample,
  AcceptanceRecord,
  Role,
  SystemConfig,
} from '../../types';
import { pickUserForWorkspaceSync } from '../utils/userSyncPayload';
import { isSystemAdmin, isCollectorsWriter } from '../utils/accessControl';
import { filterLogsForJzczSync } from '../utils/jzczLogs';

const FORBIDDEN_EMPTY_SYNC_KEYS = [
  'dtcb',
  'settlementPayouts',
  'fhctz',
  'fhctzRecords',
  'jzfp',
  'zhjzpj',
] as const;

export interface BuildSyncPayloadInput {
  managedUsers?: User[];
  logs?: ValueCreationLog[];
  /** @deprecated 工作区同步禁止携带 dtcb，即使传入也会被忽略 */
  dtcbLogs?: ValueCreationLog[];
  transactions?: InternalTransaction[];
  miningResources?: MiningResource[];
  circuitBreakers?: CircuitBreaker[];
  systemLogs?: any[];
  fhctzRecords?: any[];
  settlementPayouts?: any[];
  valueEfficiencySnapshots?: any[];
  systemConfig?: SystemConfig;
}

export function buildSyncPayload(input: BuildSyncPayloadInput) {
  return {
    users: input.managedUsers,
    logs: input.logs,
    transactions: input.transactions,
    miningResources: input.miningResources,
    circuitBreakers: input.circuitBreakers,
    systemLogs: input.systemLogs,
    settlementPayouts: input.settlementPayouts,
    valueEfficiencySnapshots: input.valueEfficiencySnapshots,
    systemConfig: input.systemConfig,
    exportEnabled: input.systemConfig?.exportEnabled,
  };
}

export interface BuildAppSyncPayloadInput {
  managedUsers: User[];
  logs: ValueCreationLog[];
  transactions: InternalTransaction[];
  miningResources: MiningResource[];
  circuitBreakers: CircuitBreaker[];
  systemLogs: SystemOperationLog[];
  meetingSamples: MeetingSample[];
  acceptanceRecords: AcceptanceRecord[];
  filterMonth: string;
  currentUser: User | null;
  includePassword?: boolean;
  systemConfig?: SystemConfig;
  overrides?: Partial<{
    users: User[];
    logs: ValueCreationLog[];
    transactions: InternalTransaction[];
    miningResources: MiningResource[];
    circuitBreakers: CircuitBreaker[];
    meetingSamples: MeetingSample[];
    acceptanceRecords: AcceptanceRecord[];
    systemConfig: SystemConfig;
    importBatchId: string;
    jydyUnits: any[];
  }>;
}

/** 从 App 当前 state 构建 sync payload，persist 与防抖 sync 共用 */
export function buildAppSyncPayload(input: BuildAppSyncPayloadInput): Record<string, unknown> {
  const { overrides, includePassword, currentUser } = input;
  const isAdmin = isSystemAdmin(currentUser);
  const isCollectorsWriterUser = isCollectorsWriter(currentUser);

  const nextUsers = overrides?.users ?? input.managedUsers;
  const nextConfig = overrides?.systemConfig ?? input.systemConfig;
  
  // 1. 数据清洗：确保同步给后端的 center/category 是标准口径（还原回填）
  // 即使是 admin 同步，也要确保不把展示层的“水库管理员”写回数据库的“统筹水库管理员”
  const sanitizedUsers = nextUsers.map(u => {
    let rawCenter = u.center;
    // 如果 center 包含括号（resolveBusinessUnitName 的典型特征），尝试还原
    if (rawCenter?.includes(' (')) {
      rawCenter = rawCenter.split(' (')[0].trim();
    }
    
    return {
      ...pickUserForWorkspaceSync(u, { includePassword }),
      center: rawCenter,
      category: u.category === '水库管理员' ? '统筹水库管理员' : u.category // 逆向还原：水库管理员 -> 统筹水库管理员
    };
  });

  const nextLogs = overrides?.logs ?? input.logs;
  const nextTxs = overrides?.transactions ?? input.transactions;
  const nextRes = overrides?.miningResources ?? input.miningResources;
  const nextCBs = overrides?.circuitBreakers ?? input.circuitBreakers;
  const nextSamples = overrides?.meetingSamples ?? input.meetingSamples;
  const nextAcc = overrides?.acceptanceRecords ?? input.acceptanceRecords;

  // 工作区同步严禁携带 dtcb（含已确权/入库单及仅剩待确权的半包）：
  // 管理员链路对非空 dtcb 走 replaceAllDtcb 全表替换，带已确权会 400、带半包会误删已确权单；
  // 新消耗单统一走 POST /api/dtcb，已确权/撤销统一走 PUT /api/audit 与 POST /api/audit/revoke-consume。
  const jzczLogs = nextLogs ? filterLogsForJzczSync(nextLogs) : undefined;
  // 快照延迟或移除：自动 sync 不附带 valueEfficiencySnapshots / jzfp，大幅缩减 payload 与前端计算开销
  const snapshots = undefined;
  const jzfpSnapshots = undefined;

  const isInitialUsersPlaceholder = 
    sanitizedUsers.length === 0 || 
    (sanitizedUsers.length <= 4 && sanitizedUsers.every(u => ['admin', '1635', 'npcxie', 'npchr'].includes(u.id)));

  const payload: Record<string, any> = {
    ...buildSyncPayload({
      managedUsers: sanitizedUsers as User[],
      logs: jzczLogs,
      dtcbLogs: undefined,
      transactions: nextTxs,
      miningResources: nextRes,
      circuitBreakers: nextCBs,
      systemLogs: overrides ? undefined : input.systemLogs,
      fhctzRecords: undefined,
      settlementPayouts: undefined,
      valueEfficiencySnapshots: snapshots,
      systemConfig: nextConfig,
    }),
    acceptanceRecords: nextAcc,
    jzfp: jzfpSnapshots,
    rdq: nextCBs,
    meetingSamples: nextSamples,
    systemConfig: nextConfig,
    exportEnabled: nextConfig?.exportEnabled,
    importBatchId: overrides?.importBatchId,
    import_batch_id: overrides?.importBatchId,
    jydyUnits: overrides?.jydyUnits,
  };

  // 强制省略 dtcb 字段，避免 workspace/sync 触发 replaceAllDtcb 门禁 400 或误清空已确权消耗单
  delete payload.dtcb;

  // 关键修复：非 Admin/CollectorsWriter 用户或未主动提交 overrides.users 时，强制省略 users 字段
  if (isCollectorsWriterUser) {
    if (!overrides?.users) {
      delete payload.users;
    }
  } else if (!isAdmin || isInitialUsersPlaceholder || overrides) {
    if (!overrides?.users) {
      delete payload.users;
    }
  }

  // 清除 undefined 字段和空数组，防止空数组清表
  Object.keys(payload).forEach(key => {
    if (payload[key] === undefined) {
      delete payload[key];
    } else if (Array.isArray(payload[key]) && payload[key].length === 0) {
      delete payload[key];
    }
  });

  // 兜底校验：禁止向服务端发送可能触发清表的空数组键
  for (const key of FORBIDDEN_EMPTY_SYNC_KEYS) {
    if (payload[key] === undefined || (Array.isArray(payload[key]) && payload[key].length === 0)) {
      delete payload[key];
    }
  }

  return payload;
}



import { TermsProvider, useTerms } from './src/hooks/useTerms';
import { safeSetItem, safeGetItem, safeRemoveItem } from './src/utils/safeLocalStorage';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { isAdminOrNpc, isGlobalReader, isSystemAdmin, parseCenterList } from './src/utils/accessControl';
import { filterUsersByCenter, filterResourcesByCenter, filterLogsByCenter, filterAuditLogsByCenter, filterTransactionsByCenter, isResourceAssignedToCenter, isCenterManagerUser } from './src/utils/centerScope';
import { isVirtualDeductionMiningId } from './src/utils/virtualDeduction';
import { TERM_FILTERED_LOGS, TERM_AUDIT_LOGS } from './src/constants/terminology';
import { useCityGuardianModal, CityGuardianModal } from './src/components/CityGuardianModal';
import { User, Role, MiningResource, ValueCreationLog, AuditStatus, RefineCategory, RefineType, InternalTransaction, TransactionStatus, SystemOperationLog, CircuitBreaker, ProjectStatus, QuotaSnapshot, AcceptanceRecord, MeetingSample, JydyUnit, SystemConfig, MineralLinkageResponse } from './types';
import { canonicalizeBusinessUnitLabel, resolveBusinessUnitName } from './src/utils/businessUnitName';
import Dashboard from './views/Dashboard';
import ValueCreation from './views/ValueCreation';
import { checkUserPermission } from './src/utils/business';
import { MENU_ITEMS } from './src/constants';
import { isDynamicCostLog } from './src/utils/costCategory';
import { calculateAuditPendingCounts } from './src/utils/auditFilter';
import Auditing from './views/Auditing';
import ResourceManagement from './views/ResourceManagement';
import Reservoir from './views/Reservoir';
import Evaluation from './views/Evaluation';
import Distribution from './views/Distribution';
import PersonnelPool from './views/PersonnelPool';
import InternalTransactions from './views/InternalTransactions';
import DynamicConsumption from './views/DynamicConsumption';
import MyAccount from './views/MyAccount';
import MobileAccount from './views/MobileAccount';
import SystemInstructions from './views/SystemInstructions';
import Sidebar from './components/Sidebar';
import Login from './src/components/Login';
import ErrorBoundary from './components/ErrorBoundary';
import ChangePasswordModal from './src/components/ChangePasswordModal';
import SystemAnnouncement from './src/components/SystemAnnouncement';
import SiteFooter from './src/components/SiteFooter';
import LegalOverlay from './src/components/LegalOverlay';
import { Watermark } from './src/components/Watermark';
import { Toaster, toast } from 'sonner';
import { 
  fetchWorkspaceData, 
  syncWorkspace, 
  putAuditLog, 
  loginWithApi, 
  saveMeetingSampleApi,
  toastApiError,
  deleteMiningResource,
  updateResource,
  setAuthToken,
  clearAuthToken,
  fetchSessionUser,
  changePasswordApi,
  getAuthToken,
  fetchJydyList,
  syncJydyList,
  triggerMineralLinkage,
  buildIdempotencyKey,
  type RevokeConsumeResponse
} from './src/api';
import { useSessionMeta } from './src/hooks/useSessionMeta';
import { useCircuitBreaker } from './src/hooks/useCircuitBreaker';
import { buildSyncPayload, buildAppSyncPayload } from './src/app/workspaceSync';
import { getLocalDateString, getLocalMonthString } from './src/utils/dateUtils';
import { roundMoney } from './src/utils/formatMoney';
import { mergeMiningResources, calibrateMiningResources } from './src/utils/miningCapacity';

const INITIAL_USERS: User[] = [
  { id: 'admin', userId: 'admin', name: '系统管理员', role: Role.Admin, category: '系统管理员', salaryPackageType: 'NPC工资包', userStatus: 'active' },
  { id: "1635", userId: "1635", name: "平台管理员", role: Role.Admin, category: "系统管理员", salaryPackageType: "NPC工资包", userStatus: "active" },
  { id: 'npcxie', userId: 'npcxie', name: 'npcxie', role: Role.npcxie, category: 'NPC', salaryPackageType: 'NPC工资包', userStatus: 'active' },
  { id: 'npchr', userId: 'npchr', name: 'npchr', role: Role.Collector, category: 'NPC', permissions: ['collectors'], salaryPackageType: 'NPC工资包', userStatus: 'active' }
];

const INITIAL_MINING_RESOURCES: MiningResource[] = [
  { 
    id: 'KS001', 
    initialRevenueCapacity: 9330000,
    initialValueCapacity: 9330000,
    types: [RefineType.Enterprise],
    valueCapacity: 9330000, // 10000000 * 0.933 (Unified benchmark)
    revenueCapacity: 9330000, // 10000000 * 0.933
    minedRevenue: 0,
    minedValue: 0,
    assignedTo: '经营单元-001',
    projectStatus: ProjectStatus.InProgress,
    pendingValue: 0,
    confirmedValue: 0,
    unconfirmedValue: 0,
    valueDepleted: false,
    pendingRevenue: 0,
    confirmedRevenue: 0,
    unconfirmedRevenue: 0,
    revenueDepleted: false,
    incentiveOutput5: 0,
    incentiveCollection2: 0
  }
];

const AppContent: React.FC = () => {
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    if (import.meta.env.VITE_USE_LOCAL_AUTH === 'true') {
      try {
        const saved = safeGetItem('shihe_user');
        return saved ? JSON.parse(saved) : null;
      } catch (e) {
        console.error('Failed to parse user from localStorage', e);
        return null;
      }
    }
    return null;
  });
  
  const [jydyUnits, setJydyUnits] = useState<JydyUnit[]>([]);

  const [managedUsers, setManagedUsers] = useState<User[]>(() => {
    try {
      const saved = safeGetItem('shihe_managed_users');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) {
      console.error('Failed to parse managedUsers from localStorage', e);
    }
    return INITIAL_USERS;
  });
  const [meetingSamples, setMeetingSamples] = useState<MeetingSample[]>([]);
  const [fhctzRecords, setFhctzRecords] = useState<any[]>([]);
  const [systemConfig, setSystemConfig] = useState<SystemConfig>({ exportEnabled: true });
  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const [isLegalOpen, setIsLegalOpen] = useState(false);
  const [legalTab, setLegalTab] = useState<'agreement' | 'privacy'>('agreement');

  // Unified session sync hook (IP, time, operation logs, clear state)
  const { clientIp, currentTime, systemLogs, addSystemLog, clearSessionState } = useSessionMeta(currentUser);
  const { modalState, showAlert, showConfirm, closeModal } = useCityGuardianModal();

  const [syncRetryTrigger, setSyncRetryTrigger] = useState(0);
  const {
    isBroken: isSyncBroken,
    retryAfter: syncRetryAfter,
    recordFailure: recordSyncFailure,
    recordSuccess: recordSyncSuccess,
    failureCount: syncFailureCount
  } = useCircuitBreaker();

  const handleOpenLegal = (tab: 'agreement' | 'privacy') => {
    setLegalTab(tab);
    setIsLegalOpen(true);
  };
  
  // 从后端获取初始数据
  useEffect(() => {
    const fetchWorkspace = async () => {
      // 切换账号或状态变化时，首先锁定写操作并重置状态
      setWorkspaceLoaded(false);
      
      if (!currentUser) return;

      // 清理前一个会话的数据快照，防止新账号短暂看到旧数据
      setManagedUsers(INITIAL_USERS);
      setLogs([]);
      setTransactions([]);
      setMiningResources([]);
      setJydyUnits([]);
      setMeetingSamples([]);
      setFhctzRecords([]);

      try {
        const [data, jydyData] = await Promise.all([
          fetchWorkspaceData(),
          fetchJydyList().catch(err => {
            console.error('Failed to fetch jydy list:', err);
            return [];
          })
        ]);

        if (jydyData && Array.isArray(jydyData)) {
          setJydyUnits(jydyData);
        }

        if (data) {
          // 原子化更新数据
          let fetchedUnits = jydyData.length > 0 ? jydyData.map(u => u.name) : [];
          if (data.managedUsers && Array.isArray(data.managedUsers)) {
            const backfilledUsers = data.managedUsers.map((u: any) => ({
              ...u,
              category: u.category === '统筹水库管理员' ? '水库管理员' : u.category,
              center: resolveBusinessUnitName(u.center, fetchedUnits) || u.center,
            }));
            setManagedUsers(backfilledUsers);
          }
          
          const rawLogs = [...(data.logs || []), ...(data.dtcb || [])];
          if (rawLogs.length > 0) {
            const backfilledLogs = rawLogs
              .filter((l: any) => l !== null && !l.deleted && l.deleted !== 1)
              .map((l: any) => ({
                ...l,
                month: l.month || getLocalMonthString(l.timestamp),
                businessDate: l.businessDate || getLocalDateString(l.timestamp),
                rawAmount: l.rawAmount ?? l.amount ?? 0,
                dynamicCost: l.dynamicCost ?? 0,
                netValue: l.netValue ?? 0
              }));
            setLogs(backfilledLogs);
          }
          if (data.transactions && Array.isArray(data.transactions)) {
            const backfilledTxs = data.transactions.map((tx: any) => ({
              ...tx,
              month: tx.month || getLocalMonthString(tx.timestamp),
              businessDate: tx.businessDate || getLocalDateString(tx.timestamp)
            }));
            setTransactions(backfilledTxs);
          }
          if (data.miningResources && Array.isArray(data.miningResources)) {
            const backfilledResources = calibrateMiningResources(data.miningResources.map((r: any) => ({
              ...r,
              // 统一步骤：加载时即完成0.933提纯转换（注：已在入库时提纯，此处仅加载无需再次乘0.933）
              revenueCapacity: r.revenueCapacity,
              valueCapacity: r.valueCapacity,
              incentiveOutput5: r.incentiveOutput5,
              incentiveCollection2: r.incentiveCollection2,
              pendingValue: r.pendingValue ?? 0,
              confirmedValue: r.confirmedValue ?? 0,
              unconfirmedValue: r.unconfirmedValue ?? 0,
              pendingRevenue: r.pendingRevenue ?? 0,
              confirmedRevenue: r.confirmedRevenue ?? 0,
              unconfirmedRevenue: r.unconfirmedRevenue ?? 0,
            })));
            setMiningResources(backfilledResources);
          }
          if (data.acceptanceRecords && Array.isArray(data.acceptanceRecords)) {
            setAcceptanceRecords(data.acceptanceRecords);
          }
          if (data.circuitBreakers && Array.isArray(data.circuitBreakers)) {
            setCircuitBreakers(data.circuitBreakers);
            if (import.meta.env.VITE_USE_LOCAL_AUTH === 'true') {
              try {
                safeSetItem('shihe_circuit_breakers', JSON.stringify(data.circuitBreakers));
              } catch (e) {
                console.warn(e);
              }
            }
          } else if (data.rdq && Array.isArray(data.rdq)) {
            setCircuitBreakers(data.rdq);
            if (import.meta.env.VITE_USE_LOCAL_AUTH === 'true') {
              try {
                safeSetItem('shihe_circuit_breakers', JSON.stringify(data.rdq));
              } catch (e) {
                console.warn(e);
              }
            }
          }
          if (data.meetingSamples && Array.isArray(data.meetingSamples)) {
            setMeetingSamples(data.meetingSamples);
          }
          const rawFhctz = data.fhctz ?? data.dividendPoolAdjustments;
          if (Array.isArray(rawFhctz)) {
            setFhctzRecords(rawFhctz);
          }
          if (data.systemConfig) {
            setSystemConfig(data.systemConfig);
          }
          // 最后且关键：标记工作区已就绪
          setWorkspaceLoaded(true);
        } else {
          // GET /api/workspace 返回空响应时禁止自动 sync，保持 workspaceLoaded 为 false
          setWorkspaceLoaded(false);
        }
      } catch (err) {
        console.error('无法从后端获取工作区数据:', err);
        toastApiError(err, '工作区加载失败，当前可能为缓存数据');
        // GET workspace 失败后禁止自动 sync，因此保持 workspaceLoaded 为 false
        setWorkspaceLoaded(false);
      }
    };
    fetchWorkspace();
    
    // 清除已废弃的数据
    if (import.meta.env.VITE_USE_LOCAL_AUTH === 'true') {
      safeRemoveItem('shihe_business_units');
    }
    
    return () => {};
  }, [currentUser]);

  const [miningResources, setMiningResources] = useState<MiningResource[]>([]);
  const [logs, setLogs] = useState<ValueCreationLog[]>([]);
  const [transactions, setTransactions] = useState<InternalTransaction[]>([]);
  const [acceptanceRecords, setAcceptanceRecords] = useState<AcceptanceRecord[]>([]);
  const [circuitBreakers, setCircuitBreakers] = useState<CircuitBreaker[]>(() => {
    if (import.meta.env.VITE_USE_LOCAL_AUTH === 'true') {
      try {
        const saved = safeGetItem('shihe_circuit_breakers');
        return saved ? JSON.parse(saved) : [];
      } catch {
        return [];
      }
    }
    return [];
  });
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isChangePasswordModalOpen, setIsChangePasswordModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('kanban');
  const [processingLogIds, setProcessingLogIds] = useState<Set<string>>(new Set());
  const [quotaSnapshots, setQuotaSnapshots] = useState<Record<string, QuotaSnapshot>>({});
  const [linkageResultsByMiningId, setLinkageResultsByMiningId] = useState<Record<string, MineralLinkageResponse>>({});
  const [filterMonth, setFilterMonth] = useState<string>(() => getLocalMonthString());

  const lastSyncedFingerprintRef = React.useRef<string>('');
  const isAutoSyncPausedRef = React.useRef<boolean>(false);
  const latestSystemLogsLenRef = React.useRef<number>(systemLogs.length);
  latestSystemLogsLenRef.current = Math.max(latestSystemLogsLenRef.current, systemLogs.length);

  const setPauseAutoSync = React.useCallback((paused: boolean) => {
    isAutoSyncPausedRef.current = paused;
    (window as any).__PAUSE_AUTO_SYNC__ = paused;
  }, []);

  const getWorkspaceFingerprint = React.useCallback((overrides?: any) => {
    const currentUsers = overrides?.users ?? managedUsers;
    const currentLogs = overrides?.logs ?? logs;
    const currentTxs = overrides?.transactions ?? transactions;
    const currentRes = overrides?.miningResources ?? miningResources;
    const currentCBs = overrides?.circuitBreakers ?? circuitBreakers;
    const currentSamples = overrides?.meetingSamples ?? meetingSamples;
    const currentRecords = overrides?.acceptanceRecords ?? acceptanceRecords;

    const currentSystemLogsLen = overrides?.systemLogsLength ?? systemLogs.length;

    return [
      currentUsers.length, currentUsers[currentUsers.length - 1]?.id, currentUsers[currentUsers.length - 1]?.category,
      currentLogs.length, currentLogs[currentLogs.length - 1]?.id, currentLogs[currentLogs.length - 1]?.status, currentLogs[currentLogs.length - 1]?.dynamicCost,
      currentTxs.length, currentTxs[currentTxs.length - 1]?.id, currentTxs[currentTxs.length - 1]?.status,
      currentRes.length, currentRes[currentRes.length - 1]?.id, currentRes[currentRes.length - 1]?.version,
      currentCBs.length, currentCBs[currentCBs.length - 1]?.id, currentCBs[currentCBs.length - 1]?.status,
      currentSystemLogsLen,
      currentSamples.length,
      currentRecords.length,
      filterMonth
    ].join('|');
  }, [managedUsers, logs, transactions, miningResources, circuitBreakers, systemLogs, meetingSamples, acceptanceRecords, filterMonth]);

  const updateLastSyncedFingerprint = React.useCallback((overrides?: any) => {
    lastSyncedFingerprintRef.current = getWorkspaceFingerprint(overrides);
  }, [getWorkspaceFingerprint]);

  const persistWorkspaceWithOverrides = React.useCallback(async (overrides?: {
    transactions?: InternalTransaction[];
    miningResources?: MiningResource[];
    logs?: ValueCreationLog[];
    users?: User[];
    circuitBreakers?: CircuitBreaker[];
    meetingSamples?: MeetingSample[];
    acceptanceRecords?: AcceptanceRecord[];
    jydyUnits?: JydyUnit[];
    importBatchId?: string;
  }, options?: { silent?: boolean; successMessage?: string; loadingMessage?: string; toastId?: string | number }) => {
    if (!currentUser) return;
    if (!workspaceLoaded) {
      toast.error('工作区尚未加载完成，请稍后再试');
      return;
    }

    let toastId: string | number | undefined = options?.toastId;
    if (!options?.silent && !toastId) {
      toastId = toast.loading(options?.loadingMessage || '保存中…');
    }

    const payload = buildAppSyncPayload({
      managedUsers,
      logs,
      transactions,
      miningResources,
      circuitBreakers,
      systemLogs,
      meetingSamples,
      acceptanceRecords,
      filterMonth,
      currentUser,
      overrides,
      includePassword: overrides?.users ? overrides.users.some(u => typeof (u as any).password === 'string' && (u as any).password.length > 0) : false
    });

    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('REQUEST_TIMEOUT_60S')), 60000);
      });

      const syncPromise = Promise.all([
        syncWorkspace(payload),
        overrides?.jydyUnits ? syncJydyList(overrides.jydyUnits) : Promise.resolve({ success: true }),
      ]);

      const results = await Promise.race([syncPromise, timeoutPromise]);
      const [syncRes] = results;
      if (syncRes && (syncRes as any).success === false) {
        throw new Error((syncRes as any).error || '数据同步失败');
      }

      updateLastSyncedFingerprint(overrides);

      if (toastId) {
        toast.success(options?.successMessage || '已落库', { id: toastId });
      } else if (!options?.silent) {
        toast.success(options?.successMessage || '已落库');
      }
    } catch (err: any) {
      console.error('Data sync error:', err);
      const is60sTimeout = err?.message === 'REQUEST_TIMEOUT_60S';
      const friendlyMsg = is60sTimeout
        ? '请求超时（60秒）。后端可能仍在处理或已完成落库，请稍后刷新页面核对处理进度，切勿重复提交！'
        : (err.message || '工作区数据同步失败');

      if (toastId) {
        toast.error(friendlyMsg, { id: toastId });
      } else {
        toastApiError(err, friendlyMsg);
      }
      throw err;
    }
  }, [currentUser, workspaceLoaded, managedUsers, logs, transactions, miningResources, circuitBreakers, meetingSamples, filterMonth, acceptanceRecords, systemLogs, updateLastSyncedFingerprint]);

  const persistWorkspaceNow = React.useCallback(async () => {
    await persistWorkspaceWithOverrides();
  }, [persistWorkspaceWithOverrides]);

  const calculateResourceImpact = (res: MiningResource, log: ValueCreationLog, oldStatus: AuditStatus | null, newStatus: AuditStatus): MiningResource => {
    // 产能相关计算全部从浏览器移除，直接返回原对象
    return res;
  };

  /**
   * 联动确权前端只发指令、不本地算额度/不本地改状态：
   * 调用 POST /api/minerals/:miningId/linkage（自动带 JWT），仅合并服务端返回结果并缓存权威 meta。
   */
  const runMineralLinkage = React.useCallback(async (miningId: string): Promise<MineralLinkageResponse> => {
    const cleanId = String(miningId || '').trim();
    if (!cleanId) {
      throw new Error('缺少项目编号，无法请求服务端联动');
    }

    const idempotencyKey = buildIdempotencyKey('mineral-linkage', cleanId, 'run');
    const res = await triggerMineralLinkage(cleanId, { idempotencyKey });
    const linkedLogs = Array.isArray(res?.linkedLogs) ? res.linkedLogs.filter(Boolean) : [];
    const serverResource = res?.mineral || res?.resource || null;

    let expectedMergedLogs: ValueCreationLog[] | undefined;
    if (linkedLogs.length > 0) {
      const mergeLinked = (prevLogs: ValueCreationLog[]): ValueCreationLog[] => {
        const linkedMap = new Map(linkedLogs.map(l => [l.id, l]));
        const next = prevLogs.map(l => (l && linkedMap.has(l.id)) ? { ...l, ...linkedMap.get(l.id)! } : l).filter(Boolean);
        const existingIds = new Set(next.map(l => l.id));
        for (const ll of linkedLogs) {
          if (ll && ll.id && !existingIds.has(ll.id)) {
            next.push(ll);
            existingIds.add(ll.id);
          }
        }
        return next;
      };
      expectedMergedLogs = mergeLinked(logs);
      setLogs(prevLogs => mergeLinked(prevLogs));
    }

    let expectedMergedResources: MiningResource[] | undefined;
    if (serverResource && serverResource.id) {
      const resourceWithMeta: MiningResource = res?.meta
        ? { ...serverResource, linkageMeta: res.meta }
        : serverResource;
      expectedMergedResources = miningResources.map(r => (r && r.id === resourceWithMeta.id) ? resourceWithMeta : r);
      setMiningResources(prev => prev.map(r => (r && r.id === resourceWithMeta.id) ? resourceWithMeta : r));
      if (res?.snapshot) {
        setQuotaSnapshots(prev => ({ ...prev, [resourceWithMeta.id]: res.snapshot! }));
      }
    }

    if (expectedMergedLogs || expectedMergedResources) {
      updateLastSyncedFingerprint({
        logs: expectedMergedLogs,
        miningResources: expectedMergedResources,
      });
    }

    const normalizedRes: MineralLinkageResponse = {
      ...res,
      miningId: res?.miningId || cleanId,
      meta: res?.meta ? { ...res.meta, updatedAt: Date.now() } : res?.meta,
    };
    setLinkageResultsByMiningId(prev => ({
      ...prev,
      [cleanId]: normalizedRes,
    }));

    return normalizedRes;
  }, [logs, miningResources, updateLastSyncedFingerprint]);

  const processLogsSubmission = React.useCallback((newLogs: ValueCreationLog[]) => {
    // F-P0-1: 禁止前端对冲覆写已确权账本，提报仅追加新流水，对冲与重算权威在后端确权响应
    setLogs(prevLogs => [...prevLogs, ...newLogs]);
  }, []);

  const processAudit = React.useCallback(async (
    logId: string,
    status: AuditStatus,
    verifiedAmount?: number,
    auditNotes?: string,
    idempotencyKey?: string,
  ) => {
    const oldLog = logs.find(l => l && l.id === logId);
    if (!oldLog) return;

    // 1. 按钮禁用/连点保护
    setProcessingLogIds(prev => new Set(prev).add(logId));

    try {
      // 2. 调用统一接口层确权（透传稳定 Idempotency-Key；生产账务打 f:\hd\server）
      const extras =
        verifiedAmount != null || auditNotes || idempotencyKey
          ? { verifiedAmount, auditNotes, idempotencyKey }
          : undefined;
      const res = await putAuditLog(logId, status, extras);
      if (!res) {
        throw new Error('确权服务未返回有效数据');
      }
      const { log: serverLog, snapshot, linkedLogs = [], recalibratedLogs = [] } = res;
      const serverResource = res.resource || res.mineral;
      const targetLog = serverLog ? { ...oldLog, ...serverLog } : { ...oldLog, status, confirmedAt: Date.now() };
      const hasRecalibrated = Array.isArray(recalibratedLogs) && recalibratedLogs.length > 0;

      // 3. 更新界面数据 (仅合并后端权威响应，禁止浏览器本地对冲改写已确权流水再 sync)
      const mergeAuditLogs = (prevLogs: ValueCreationLog[]): ValueCreationLog[] => {
        let updatedLogs = prevLogs.map(l => (l && l.id === logId) ? targetLog : l).filter(Boolean);

        // 合并服务端联动确权产出的关联日志
        if (linkedLogs && Array.isArray(linkedLogs) && linkedLogs.length > 0) {
          const validLinked = linkedLogs.filter(Boolean);
          const linkedMap = new Map(validLinked.map(l => [l.id, l]));
          updatedLogs = updatedLogs.map(l => (l && linkedMap.has(l.id)) ? { ...l, ...linkedMap.get(l.id)! } : l);
          const existingIds = new Set(updatedLogs.map(l => l.id));
          for (const ll of validLinked) {
            if (ll && ll.id && !existingIds.has(ll.id)) {
              updatedLogs.push(ll);
              existingIds.add(ll.id);
            }
          }
        }

        // 仅当服务端显式返回 recalibratedLogs 时合并；缺失时绝不调用前端对冲改写已确权账本
        if (hasRecalibrated) {
          const validRecal = recalibratedLogs.filter(Boolean);
          const recalMap = new Map(validRecal.map(l => [l.id, l]));
          updatedLogs = updatedLogs.map(l => (l && recalMap.has(l.id)) ? { ...l, ...recalMap.get(l.id)! } : l);
        }

        return updatedLogs.filter(Boolean);
      };

      const expectedMergedLogs = mergeAuditLogs(logs);
      setLogs(prevLogs => mergeAuditLogs(prevLogs));

      let expectedMergedResources: MiningResource[] | undefined;
      if (serverResource && serverResource.id) {
        expectedMergedResources = miningResources.map(r => (r && r.id === serverResource.id) ? serverResource : r);
        setMiningResources(prevResources => prevResources.map(r => (r && r.id === serverResource.id) ? serverResource : r));
        if (snapshot) {
          setQuotaSnapshots(prev => ({ ...prev, [serverResource.id]: snapshot }));
        }
      }

      const auditLinkageMeta = res.meta || res.linkageMeta || serverResource?.linkageMeta;
      const auditMiningId = serverResource?.id || targetLog?.miningId;
      if (auditMiningId && (auditLinkageMeta || res.skipReason !== undefined || res.linkedCount !== undefined)) {
        setLinkageResultsByMiningId(prev => ({
          ...prev,
          [auditMiningId]: {
            miningId: auditMiningId,
            linkedCount: res.linkedCount ?? (Array.isArray(linkedLogs) ? linkedLogs.length : undefined),
            skipReason: res.skipReason ?? auditLinkageMeta?.skipReason ?? null,
            meta: auditLinkageMeta ? { ...auditLinkageMeta, updatedAt: Date.now() } : undefined,
            linkedLogs,
            mineral: serverResource || null,
          },
        }));
      }

      const nextSystemLogsLength = Math.min(500, systemLogs.length + 1);

      // 确权由权威接口落库，同步更新本地指纹（含紧随其后的本地操作日志增量）避免防抖 auto-sync 把本地快照反推覆写后端
      updateLastSyncedFingerprint({
        logs: expectedMergedLogs,
        miningResources: expectedMergedResources,
        systemLogsLength: nextSystemLogsLength,
      });

      // 若响应缺少 recalibratedLogs 且为非虚拟项目确权，触发只读拉数核对服务端最新账本（禁止本地私自改账）
      if (
        status === AuditStatus.Confirmed &&
        !hasRecalibrated &&
        targetLog &&
        targetLog.miningId &&
        !isVirtualDeductionMiningId(targetLog.miningId) &&
        targetLog.miningId !== '统筹池'
      ) {
        try {
          const fresh = await fetchWorkspaceData();
          if (fresh) {
            const combinedLogs = fresh.logs || fresh.dtcb ? [...(fresh.logs || []), ...(fresh.dtcb || [])] : undefined;
            const calibratedRes = fresh.miningResources ? calibrateMiningResources(fresh.miningResources) : undefined;
            if (combinedLogs) setLogs(combinedLogs);
            if (calibratedRes) setMiningResources(calibratedRes);
            updateLastSyncedFingerprint({
              logs: combinedLogs,
              miningResources: calibratedRes,
              systemLogsLength: nextSystemLogsLength,
            });
          }
        } catch (refreshErr) {
          console.warn('确权后只读拉取工作区失败:', refreshErr);
          toast.info('确权已落库，请刷新页面核对最新对冲与余额结果');
        }
      }

      addSystemLog('价值确权', `将流水 ${logId} 的状态更新为 ${status} (后端执行${linkedLogs && linkedLogs.length > 0 ? `，联动确权 ${linkedLogs.length} 条记录` : ''})`);
      toast.success('确权成功');
      return true;
    } catch (err: any) {
      console.error('Audit failed:', err);
      toastApiError(err, '确权操作失败');
      return false;
    } finally {
      // 4. 清除正在处理的标记
      setProcessingLogIds(prev => {
        const next = new Set(prev);
        next.delete(logId);
        return next;
      });
    }
  }, [logs, miningResources, systemLogs.length, addSystemLog, updateLastSyncedFingerprint]);

  // 撤销消耗确权后仅以服务端回传结果为准同步界面状态（前端禁止做冲销计算）
  const handleRevokeConsumeSuccess = React.useCallback((res: RevokeConsumeResponse, revokeReason: string, fallbackBillId?: string) => {
    const serverLog = res?.log ?? null;
    const serverResource = res?.mineral || res?.resource || null;
    const serverSnapshot = res?.quota || res?.snapshot || null;
    const recalibratedLogs = Array.isArray(res?.recalibratedLogs) ? res.recalibratedLogs.filter(Boolean) : [];
    const targetLogId = String(serverLog?.id ?? fallbackBillId ?? '').trim();

    const mergeLogRow = (prev: ValueCreationLog, incoming: ValueCreationLog): ValueCreationLog => {
      const merged: ValueCreationLog = { ...prev, ...incoming };
      const rawStatus = String(merged.status ?? '').trim();
      if (rawStatus === 'Pending' || rawStatus === '待确权') {
        merged.status = AuditStatus.Pending;
      }
      if (
        merged.status === AuditStatus.Pending &&
        (incoming.confirmedAt == null || (incoming.confirmedAt as unknown) === '' || (incoming.confirmedAt as unknown) === 0)
      ) {
        merged.confirmedAt = undefined;
      }
      return merged;
    };

    const mergeRevokeLogs = (prevLogs: ValueCreationLog[]): ValueCreationLog[] => {
      let updated = prevLogs.filter(Boolean);
      if (serverLog && serverLog.id) {
        updated = updated.map(l => (l.id === serverLog.id ? mergeLogRow(l, serverLog) : l));
      } else if (targetLogId) {
        updated = updated.map(l =>
          l.id === targetLogId ? { ...l, status: AuditStatus.Pending, confirmedAt: undefined } : l
        );
      }
      if (recalibratedLogs.length > 0) {
        const recalMap = new Map(recalibratedLogs.map(l => [l.id, l]));
        updated = updated.map(l => (recalMap.has(l.id) ? mergeLogRow(l, recalMap.get(l.id)!) : l));
      }
      return updated;
    };

    const expectedMergedLogs = mergeRevokeLogs(logs);
    setLogs(prevLogs => mergeRevokeLogs(prevLogs));

    let expectedMergedResources: MiningResource[] | undefined;
    if (serverResource && serverResource.id) {
      expectedMergedResources = miningResources.map(r => (r && r.id === serverResource.id) ? serverResource : r);
      setMiningResources(prev => prev.map(r => (r && r.id === serverResource.id) ? serverResource : r));
    }

    const snapshotMiningId = String(serverResource?.id ?? serverLog?.miningId ?? res?.affectedMiningId ?? '').trim();
    if (serverSnapshot && snapshotMiningId) {
      setQuotaSnapshots(prev => ({ ...prev, [snapshotMiningId]: serverSnapshot }));
    }

    const nextSystemLogsLen = Math.min(500, systemLogs.length + 1);
    latestSystemLogsLenRef.current = nextSystemLogsLen;
    updateLastSyncedFingerprint({
      logs: expectedMergedLogs,
      miningResources: expectedMergedResources,
      systemLogsLength: nextSystemLogsLen,
    });

    const displayId = targetLogId ? (targetLogId.startsWith('#') ? targetLogId : `#${targetLogId}`) : '#—';
    addSystemLog('撤销消耗确权', `撤销单据 ${displayId} 的消耗确权状态并冲销关联积分包与权重，原因：${revokeReason}`);
  }, [logs, miningResources, systemLogs.length, addSystemLog, updateLastSyncedFingerprint]);

  const onSystemAdjustment = React.useCallback((log: ValueCreationLog, details: string) => {
    processLogsSubmission([log]);
    addSystemLog('系统调节', details);
  }, [processLogsSubmission, addSystemLog]);

  const onLogSubmit = React.useCallback((newLogs: ValueCreationLog | ValueCreationLog[], options?: { isImport?: boolean; skipSystemLogs?: boolean }) => {
    const logsToAdd = Array.isArray(newLogs) ? newLogs : [newLogs];
    processLogsSubmission(logsToAdd);
    if (options?.isImport) {
      addSystemLog('批量导入', `成功批量导入确权了 ${logsToAdd.length} 条价值创造记录`);
    } else if (!options?.skipSystemLogs) {
      logsToAdd.forEach(log => {
        addSystemLog('产出申报', `提交了 ${log.amount} 积分的 ${log.category} 产出申报`);
      });
    }
  }, [processLogsSubmission, addSystemLog]);

  const onConsumptionSubmit = React.useCallback((newLog: ValueCreationLog | ValueCreationLog[]) => {
    const logsArray = Array.isArray(newLog) ? newLog : [newLog];
    const expectedLogs = [...logs, ...logsArray];
    // 新消耗单已通过 POST /api/dtcb 独立落库，先同步指纹避免 500ms 后误触发冗余 workspace/sync
    updateLastSyncedFingerprint({
      logs: expectedLogs,
      systemLogsLength: Math.min(500, systemLogs.length + logsArray.length),
    });
    processLogsSubmission(logsArray);
    logsArray.forEach(log => {
      const isHedge = log.status === AuditStatus.Confirmed && isDynamicCostLog(log) && log.costCategory === 'C';
      addSystemLog('成本消耗', `提交了 ${log.dynamicCost} 积分 of ${log.costCategory} 成本消耗${isHedge ? ' (并触发动态对冲)' : ''}`);
    });
  }, [logs, systemLogs.length, updateLastSyncedFingerprint, processLogsSubmission, addSystemLog]);

  const onSubmitTransaction = React.useCallback(async (txOrTxs: InternalTransaction | InternalTransaction[], updatedResources?: MiningResource[]) => {
    const txList = Array.isArray(txOrTxs) ? txOrTxs : [txOrTxs];
    if (txList.length === 0) return;

    let nextTxs: InternalTransaction[] = [];
    setTransactions(prev => {
      let current = [...prev];
      for (const tx of txList) {
        const index = current.findIndex(t => t.id === tx.id);
        if (index >= 0) {
          current[index] = tx;
        } else {
          current.push(tx);
        }
      }
      nextTxs = current;
      return nextTxs;
    });

    if (updatedResources && updatedResources.length > 0) {
      setMiningResources(prev => {
        const next = [...prev];
        for (const item of updatedResources) {
          const index = next.findIndex(r => r.id === item.id);
          if (index >= 0) {
            next[index] = item;
          } else {
            next.push(item);
          }
        }
        return next;
      });
    }
    try {
      await persistWorkspaceWithOverrides({ 
        transactions: nextTxs, 
        miningResources: updatedResources 
      }, { successMessage: '内部交易提交成功' });
    } catch (err: any) {
      toastApiError(err, '内部交易同步失败');
    }
    for (const tx of txList) {
      addSystemLog('内部交易', `发起了/修改了 ${tx.amount} 额度的 ${tx.type} 交易 (${tx.id})`);
    }
  }, [addSystemLog, persistWorkspaceWithOverrides]);

  const onAuditTransaction = React.useCallback(async (txIdOrList: string | string[], status: TransactionStatus, updatedResource?: MiningResource | MiningResource[]) => {
    const idList = Array.isArray(txIdOrList) ? txIdOrList : [txIdOrList];
    let nextTxs: InternalTransaction[] = [];
    setTransactions(prev => {
      nextTxs = prev.map(t => idList.includes(t.id) ? { ...t, status } : t);
      return nextTxs;
    });
    
    let resListToSync: MiningResource[] | undefined = undefined;
    if (updatedResource) {
      const resList = Array.isArray(updatedResource) ? updatedResource : [updatedResource];
      resListToSync = resList;
      setMiningResources(prev => {
        const ids = new Set(prev.map(r => r.id));
        return [
          ...prev.map(r => resList.find(x => x.id === r.id) || r),
          ...resList.filter(x => !ids.has(x.id))
        ];
      });
    }
    try {
      await persistWorkspaceWithOverrides({ 
        transactions: nextTxs, 
        miningResources: resListToSync // 仅同步变更的矿山资源，不要带全量 miningResources 避免非管理员403
      }, { successMessage: '交易审核成功' });
    } catch (err: any) {
      toastApiError(err, '交易审核同步失败');
    }
    idList.forEach(id => addSystemLog('交易审核', `将交易 ${id} 的状态更新为 ${status}`));
  }, [addSystemLog, persistWorkspaceWithOverrides]);

  const onAddCircuitBreaker = React.useCallback(async (cb: CircuitBreaker) => {
    let nextCBs: CircuitBreaker[] = [];
    setCircuitBreakers(prev => {
      const exists = prev.some(item => item.id === cb.id);
      nextCBs = exists ? prev.map(item => item.id === cb.id ? cb : item) : [...prev, cb];
      if (import.meta.env.VITE_USE_LOCAL_AUTH === 'true') {
        try {
          safeSetItem('shihe_circuit_breakers', JSON.stringify(nextCBs));
        } catch (e) {
          console.warn(e);
        }
      }
      return nextCBs;
    });
    try {
      await persistWorkspaceWithOverrides({ circuitBreakers: nextCBs }, { successMessage: '熔断触发成功' });
    } catch (err: any) {
      toastApiError(err, '熔断触发同步失败');
    }
    addSystemLog('熔断触发', `对 ${cb.targetName} 触发了熔断，原因：${cb.reason}`);
  }, [addSystemLog, persistWorkspaceWithOverrides]);

  const onRecoverCircuitBreaker = React.useCallback(async (id: string) => {
    let nextCBs: CircuitBreaker[] = [];
    let cbItem: CircuitBreaker | undefined;
    setCircuitBreakers(prev => {
      cbItem = prev.find(c => c.id === id);
      nextCBs = prev.map(cb => cb.id === id ? { ...cb, status: 'recovered' as const } : cb);
      if (import.meta.env.VITE_USE_LOCAL_AUTH === 'true') {
        try {
          safeSetItem('shihe_circuit_breakers', JSON.stringify(nextCBs));
        } catch (e) {
          console.warn(e);
        }
      }
      return nextCBs;
    });
    try {
      await persistWorkspaceWithOverrides({ circuitBreakers: nextCBs }, { successMessage: '熔断恢复成功' });
    } catch (err: any) {
      toastApiError(err, '熔断恢复同步失败');
    }
    if (cbItem && cbItem.status === 'active') {
      addSystemLog('熔断恢复', `恢复了 ${cbItem.targetName} 的熔断`);
    }
  }, [addSystemLog, persistWorkspaceWithOverrides]);

  const onAddResources = React.useCallback(async (newResources: MiningResource[]) => {
    if (!newResources || newResources.length === 0) return;
    const merged = mergeMiningResources(miningResources, newResources);
    if (merged.length === 0) {
      toast.error('本地项目列表为空，拒绝同步');
      return;
    }
    setMiningResources(merged);
    try {
      await persistWorkspaceWithOverrides({ miningResources: merged });
      const idSample = newResources.map(r => r.id).slice(0, 5).join(', ');
      addSystemLog('资源管理', `批量导入了 ${newResources.length} 个项目资源: ${idSample}${newResources.length > 5 ? ' 等' : ''}`);
    } catch (err: any) {
      toastApiError(err, '批量新增资源同步失败');
      throw err;
    }
  }, [addSystemLog, persistWorkspaceWithOverrides, miningResources]);

  const onAddResource = React.useCallback(async (res: MiningResource) => {
    const nextRes = mergeMiningResources(miningResources, [res]);
    if (nextRes.length === 0) {
      toast.error('本地项目列表为空，拒绝同步');
      return;
    }
    setMiningResources(nextRes);
    try {
      await persistWorkspaceWithOverrides({ miningResources: nextRes }, { successMessage: '新增资源成功' });
      addSystemLog('资源管理', `新增了项目资源 ${res.id}`);
    } catch (err: any) {
      toastApiError(err, '新增资源同步失败');
      throw err;
    }
  }, [addSystemLog, persistWorkspaceWithOverrides, miningResources]);

  const onUpdateResource = React.useCallback(async (res: MiningResource) => {
    try {
      await updateResource(res.id, res);
      setMiningResources(prev => prev.map(r => r.id === res.id ? res : r));
      toast.success('更新资源成功');
      addSystemLog('资源管理', `更新了项目资源 ${res.id}`);
    } catch (err: any) {
      toastApiError(err, '更新项目资源失败');
      throw err;
    }
  }, [addSystemLog]);

  const onDeleteResource = React.useCallback(async (id: string) => {
    try {
      await deleteMiningResource(id);
      setMiningResources(prev => prev.filter(r => r.id !== id));
      toast.success('删除资源成功');
      addSystemLog('资源管理', `删除了项目资源 ${id}`);
      return true;
    } catch (err: any) {
      toastApiError(err, '删除项目资源失败');
      return false;
    }
  }, [addSystemLog]);

  const onDeleteLog = React.useCallback((logId: string) => {
    showConfirm(`确定要删除审计记录 #${logId} 吗？此操作不可逆！`, async () => {
      const nowStr = new Date().toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
      let previousLogs: ValueCreationLog[] = [];
      let nextLogs: ValueCreationLog[] = [];

      setLogs(prev => {
        previousLogs = prev;
        nextLogs = prev.map(l => l.id === logId ? { ...l, deleted: true, deletedAt: nowStr } : l);
        return nextLogs;
      });

      addSystemLog("删除审计记录", "删除编号 #" + logId + "，时间: " + nowStr);

      try {
        await persistWorkspaceWithOverrides({ logs: nextLogs });
        showAlert('已删除');
      } catch (err: any) {
        setLogs(previousLogs);
        toastApiError(err, '删除流水失败');
      }
    });
  }, [addSystemLog, showConfirm, showAlert, persistWorkspaceWithOverrides]);

  const onUpdateUsers = React.useCallback((newUsers: User[]) => {
    setManagedUsers(newUsers);
    // 如果当前登录用户在更新列表中，同步更新当前用户信息（勿用空 permissions 盖掉当前会话）
    if (currentUser) {
      const updatedSelf = newUsers.find(u => u.id === currentUser.id);
      if (updatedSelf) {
        setCurrentUser(prev => {
          if (!prev) return updatedSelf;
          let finalPermissions = updatedSelf.permissions;
          if ((!finalPermissions || finalPermissions.length === 0) && (prev.permissions && prev.permissions.length > 0)) {
            finalPermissions = prev.permissions;
          }
          return {
            ...updatedSelf,
            permissions: finalPermissions
          };
        });
      }
    }
    addSystemLog('用户管理', `同步了 ${newUsers.length} 位用户信息`);
  }, [currentUser, addSystemLog]);

  const onUpdatePassword = React.useCallback(async (
    userId: string,
    newPassword: string,
    oldPassword?: string,
    isAdminReset?: boolean,
  ): Promise<boolean> => {
    try {
      const targetIsSelf = !isAdminReset || (currentUser != null && currentUser.id === userId);
      // 改本人密码默认使用 Token 用户（不透传任意表单 userId）；管理员改他人显式走 isAdminReset 并依赖后端鉴权
      await changePasswordApi(userId, newPassword, oldPassword, {
        isAdminReset: !targetIsSelf,
      });
      const logTargetId = targetIsSelf ? (currentUser?.id || userId) : userId;
      addSystemLog('安全设置', `用户 ${logTargetId} 成功修改了密码`);
      
      // 更新当前用户状态，避免再次弹出改密弹窗
      if (currentUser && targetIsSelf) {
        setCurrentUser(prev => prev ? { ...prev, mustChangePassword: false, isFirstLogin: false } : null);
      }
      
      return true;
    } catch (err) {
      toastApiError(err);
      return false;
    }
  }, [addSystemLog, currentUser]);

  const onAuthenticate = React.useCallback(async (userId: string, password: string): Promise<User | null> => {
    try {
      const data = await loginWithApi(userId, password);
      if (data && data.user) {
        addSystemLog('用户登录', `用户 ${data.user.name} (${data.user.userId || data.user.id}) 成功登录系统`, data.user, data.clientIp);
        return data.user;
      }
      return null;
    } catch (err: any) {
      console.error('登录异常:', err);
      if (err.status === 403) {
        return Promise.reject(new Error(err.message || '账号已被锁定或已离职'));
      }
      return null;
    }
  }, [addSystemLog]);

  const onClearTestData = React.useCallback(() => {
    setLogs([]);
    setMiningResources(INITIAL_MINING_RESOURCES);
    setManagedUsers(INITIAL_USERS);
    setTransactions([]);
    safeSetItem('cleared_test_data_v2', 'true');
    addSystemLog('系统维护', '清空了所有测试数据并重置资源状态');
  }, [addSystemLog]);

  // 联动确权唯一写库权威为服务端；前端不再保留任何自动改 status/confirmationType 的本地联动副作用。

  // 2. 数据处理与初始加载 (仅本地单机模式读取/初始化 localStorage)
  useEffect(() => {
    if (import.meta.env.VITE_USE_LOCAL_AUTH === 'true') {
      if (!safeGetItem('cleared_test_data_v2')) {
        onClearTestData();
        return;
      }

      try {
        const savedResources = safeGetItem('shihe_resources');
        if (savedResources) setMiningResources(calibrateMiningResources(JSON.parse(savedResources)));
      } catch (e) {
        console.warn('Failed to parse shihe_resources from localStorage', e);
      }

      try {
        const savedTransactions = safeGetItem('shihe_transactions');
        if (savedTransactions) setTransactions(JSON.parse(savedTransactions));
      } catch (e) {
        console.warn('Failed to parse shihe_transactions from localStorage', e);
      }
    }
  }, [onClearTestData]);

  // 3. 数据持久化与后端同步 (500ms 去抖动，动静分离与静默同步)
  useEffect(() => {
    // 导入或特别操作期间暂停自动 sync，规避并发与重复写库
    if (isAutoSyncPausedRef.current || (window as any).__PAUSE_AUTO_SYNC__) {
      return;
    }

    const currentFingerprint = getWorkspaceFingerprint();

    // 显式写库已更新 fingerprint 或数据未变动，跳过自动 sync 避免重复请求
    if (currentFingerprint === lastSyncedFingerprintRef.current) {
      return;
    }

    const syncData = async () => {
      // 门禁：未登录或未完成首次加载，不允许同步写
      if (!currentUser || !workspaceLoaded) return;
      if (isSyncBroken) {
        console.log('自动同步已熔断，等待自动重试中...');
        return;
      }

      try {
        const payload = buildAppSyncPayload({
          managedUsers,
          logs,
          transactions,
          miningResources,
          circuitBreakers,
          systemLogs,
          meetingSamples,
          acceptanceRecords,
          filterMonth,
          currentUser,
          includePassword: false
        });
        
        await syncWorkspace(payload);
        recordSyncSuccess();
        lastSyncedFingerprintRef.current = currentFingerprint;
      } catch (err: any) {
        console.error('自动同步数据失败:', err);
        const retryCallback = () => {
          setSyncRetryTrigger(prev => prev + 1);
        };
        recordSyncFailure(retryCallback);
        
        const nextCount = syncFailureCount + 1;
        const waitMinutes = nextCount === 1 ? 5 : nextCount === 2 ? 10 : 30;
        toast.error(`自动同步失败，系统将在 ${waitMinutes} 分钟后自动重试`, { id: 'auto-sync-breaker' });
      }
    };

    // 只有在加载完成后才执行同步
    if (currentUser && workspaceLoaded) {
      const timer = setTimeout(syncData, 500); // 500ms 防抖，响应迅速且不频繁
      
      if (import.meta.env.VITE_USE_LOCAL_AUTH === 'true') {
        // E′-6 规则澄清: shihe_* 本地缓存仅作为客户端前端暂存与开发环境保底，非权威主账本；服务端 API 接口及工作区同步 payload 为权威源。
        safeSetItem('shihe_managed_users', JSON.stringify(managedUsers));
      }

      return () => clearTimeout(timer);
    }
  }, [managedUsers, logs, transactions, miningResources, circuitBreakers, systemLogs, meetingSamples, acceptanceRecords, filterMonth, currentUser, workspaceLoaded, getWorkspaceFingerprint, isSyncBroken, syncFailureCount, syncRetryTrigger, recordSyncFailure, recordSyncSuccess]);

  useEffect(() => {
    if (import.meta.env.VITE_USE_LOCAL_AUTH === 'true') {
      try {
        safeSetItem('shihe_resources', JSON.stringify(miningResources));
        safeSetItem('shihe_circuit_breakers', JSON.stringify(circuitBreakers));
        safeSetItem('shihe_user', JSON.stringify(currentUser));
      } catch (e) {
        console.warn('Failed to save state to localStorage', e);
      }
    }
  }, [miningResources, circuitBreakers, currentUser]);

  // 自动恢复过期的熔断
  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now();
      setCircuitBreakers(prev => {
        let changed = false;
        const next = prev.map(cb => {
          if (cb.status === 'active' && cb.expiresAt <= now) {
            changed = true;
            return { ...cb, status: 'recovered' as const };
          }
          return cb;
        });
        if (changed) {
          addSystemLog('系统维护', '自动恢复了过期的熔断保护记录');
        }
        return changed ? next : prev;
      });
    }, 30000); // 每 30 秒检查一次
    return () => clearInterval(interval);
  }, [addSystemLog]);

  const handleSwitchUser = (user: User) => {
    addSystemLog('切换智能体', `从 ${currentUser?.name || ''} 切换到 ${user.name}`, user);
    setCurrentUser(user);
    
    const isAllowed = checkUserPermission(user, activeTab);
    if (!isAllowed) {
      const firstAllowed = MENU_ITEMS.find(item => checkUserPermission(user, item.id))?.id || 'collectors';
      setActiveTab(firstAllowed);
    }
  };

  const handleLogout = () => {
    if (currentUser) {
      addSystemLog('退出登录', `用户 ${currentUser.name} 退出系统登录`, currentUser);
    }
    clearSessionState();
    setCurrentUser(null);
    setWorkspaceLoaded(false);
    setManagedUsers(INITIAL_USERS);
    setLogs([]);
    setTransactions([]);
    setMiningResources([]);
    setMeetingSamples([]);
  };

  // F5 session restoration
  useEffect(() => {
    const restoreSession = async () => {
      const token = getAuthToken();
      if (!token) {
        if (currentUser) {
          handleLogout();
        }
        return;
      }
      try {
        const user = await fetchSessionUser();
        setCurrentUser(user);
        if (import.meta.env.VITE_USE_LOCAL_AUTH === 'true') {
          try {
            safeSetItem('shihe_user', JSON.stringify(user));
          } catch (e) {
            console.warn('Failed to save shihe_user to localStorage:', e);
          }
        }
      } catch (err) {
        console.error('Session verification failed on mount:', err);
        clearAuthToken();
        handleLogout();
        toast.error('会话已过期，请重新登录');
      }
    };
    restoreSession();
  }, []);

  const isAdminOrNPC = currentUser ? isAdminOrNpc(currentUser) : false;
  const isGlobal = currentUser ? isGlobalReader(currentUser) : false;
  
  const filteredUsers = useMemo(() => {
    return filterUsersByCenter(managedUsers, currentUser);
  }, [managedUsers, currentUser]);

  const filteredResources = useMemo(() => {
    return filterResourcesByCenter(miningResources, currentUser);
  }, [miningResources, currentUser]);

  // 日志网关 1：${TERM_FILTERED_LOGS} (仅 jzcz 价值创造，供价值动态流 / 收款轨与产值轨展示)
  const filteredLogs = useMemo(() => {
    const centerLogs = filterLogsByCenter(logs, miningResources, currentUser);
    return centerLogs.filter(l => !isDynamicCostLog(l));
  }, [logs, miningResources, currentUser]);

  // 日志网关 2：${TERM_AUDIT_LOGS} (jzcz ∪ dtcb 动态消耗，供成本确权待办与审计)
  const auditLogs = useMemo(() => {
    return filterAuditLogsByCenter(logs, miningResources, currentUser, managedUsers);
  }, [logs, miningResources, currentUser, managedUsers]);

  const auditPendingCounts = useMemo(() => {
    if (!currentUser) return { pendingRevenueCount: 0, pendingConsumptionCount: 0, pendingLinkedCount: 0, totalPendingCount: 0 };
    return calculateAuditPendingCounts(auditLogs, currentUser);
  }, [auditLogs, currentUser]);

  const hasAutoNavigatedRef = React.useRef(false);

  useEffect(() => {
    if (workspaceLoaded && currentUser && !hasAutoNavigatedRef.current) {
      hasAutoNavigatedRef.current = true;
      const redirectKey = safeGetItem('shihe_redirect_tab') || sessionStorage.getItem('shihe_redirect_tab');
      if (redirectKey && checkUserPermission(currentUser, redirectKey)) {
        setActiveTab(redirectKey);
        safeRemoveItem('shihe_redirect_tab');
        sessionStorage.removeItem('shihe_redirect_tab');
      } else {
        if (auditPendingCounts.totalPendingCount > 0 && checkUserPermission(currentUser, 'audit')) {
          setActiveTab('audit');
        }
      }
    }
  }, [workspaceLoaded, currentUser, auditPendingCounts.totalPendingCount]);

  useEffect(() => {
    const permTarget = activeTab === 'mobile-account' ? 'account' : activeTab;
    if (currentUser && !checkUserPermission(currentUser, permTarget)) {
      const firstAllowed = MENU_ITEMS.find(item => checkUserPermission(currentUser, item.id))?.id || 'collectors';
      setActiveTab(firstAllowed);
    }
  }, [currentUser, activeTab]);

  useEffect(() => {
    const syncHashRoute = () => {
      const hash = window.location.hash;
      if (hash === '#/mobile-account' || hash.startsWith('#/mobile-account?')) {
        setActiveTab('mobile-account');
      } else if (hash === '#/dynamic-consumption' || hash.startsWith('#/dynamic-consumption?')) {
        setActiveTab('consumption');
      }
    };
    syncHashRoute();
    window.addEventListener('hashchange', syncHashRoute);
    return () => window.removeEventListener('hashchange', syncHashRoute);
  }, []);

  const filteredTransactions = useMemo(() => {
    return filterTransactionsByCenter(transactions, currentUser, managedUsers);
  }, [transactions, currentUser, managedUsers]);

  const filteredCircuitBreakers = useMemo(() => {
    if (!currentUser) return [];
    if (isGlobal) return circuitBreakers;
    const centerUserIds = new Set(filteredUsers.map(u => u.id));
    const resourceIds = new Set(filteredResources.map(r => r.id));
    const centers = parseCenterList(currentUser.center);
    return circuitBreakers.filter(cb => 
      centerUserIds.has(cb.targetId) || 
      resourceIds.has(cb.targetId) || 
      (cb.targetName && centers.some(c => cb.targetName.toUpperCase().includes(c)))
    );
  }, [circuitBreakers, filteredUsers, filteredResources, currentUser, isGlobal]);

  const onSaveMeetingSample = React.useCallback(async (sample: MeetingSample): Promise<boolean> => {
    try {
      const res = await saveMeetingSampleApi(sample);
      if (res && res.success) {
        setMeetingSamples(prev => {
          const idx = prev.findIndex(s => s.id === sample.id);
          const next = idx !== -1 ? prev.map(s => s.id === sample.id ? sample : s) : [...prev, sample];
          persistWorkspaceWithOverrides({ meetingSamples: next });
          return next;
        });
        addSystemLog('会务留样', `生成并冻结了【${sample.label}】(${sample.periodKey}) 数据`);
        return true;
      }
      return false;
    } catch (err) {
      console.error('保存会务留样失败:', err);
      return false;
    }
  }, [addSystemLog, persistWorkspaceWithOverrides]);

  const { t } = useTerms();

  const MODULE_META: Record<string, { title: string; icon: string }> = useMemo(() => ({
    kanban: {
      title: t('business_dashboard', '经营看板'),
      icon: '📊'
    },
    resources: {
      title: '项目资源',
      icon: '🗺️'
    },
    creation: {
      title: t('value_creation', '价值创造'),
      icon: '💎'
    },
    consumption: {
      title: t('dynamic_consumption', '动态消耗'),
      icon: '📉'
    },
    audit: {
      title: t('value_audit', '价值确权'),
      icon: '🛡️'
    },
    transactions: {
      title: t('internal_transaction', '内部交易'),
      icon: '🤝'
    },
    evaluation: {
      title: t('value_evaluation', '价值评价'),
      icon: '⚖️'
    },
    distribution: {
      title: t('value_distribution', '价值分配'),
      icon: '💸'
    },
    reservoir: {
      title: t('admin_management', '后台管理'),
      icon: '⚙️'
    },
    collectors: {
      title: t('collectors_pool', '采集主体'),
      icon: '📋'
    },
    personnel: {
      title: t('personnel_pool', '人事矩阵'),
      icon: '👥'
    },
    account: {
      title: t('my_account', '我的帐户'),
      icon: '👤'
    },
    'mobile-account': {
      title: t('my_account', '我的帐户'),
      icon: '📱'
    },
    instructions: {
      title: t('system_instructions', '系统说明'),
      icon: '📖'
    }
  }), [t]);

  const mainScrollRef = useRef<HTMLElement>(null);

  const handleTabChange = React.useCallback((tab: string) => {
    setActiveTab(tab);
    setIsMobileMenuOpen(false);
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTo({ top: 0, behavior: 'instant' });
    }
  }, []);

  useEffect(() => {
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTo({ top: 0, behavior: 'instant' });
    }
  }, [activeTab]);

  const activeModuleMeta = MODULE_META[activeTab] || {
    title: '城市守护者',
    icon: '🏢'
  };

  const effectiveBusinessUnits = useMemo(() => {
    const list = new Set<string>();
    (jydyUnits || []).forEach(u => { if (u && u.name) list.add(u.name); });
    (managedUsers || []).forEach(u => {
      if (u && u.center && u.center !== '统筹水库' && u.center !== '公司' && u.center !== '总部') {
        list.add(u.center);
      }
    });
    return Array.from(list);
  }, [jydyUnits, managedUsers]);

  const tabProps = useMemo(() => {
    if (!currentUser) return {} as any;
    return {
      kanban: { 
        logs: auditLogs, 
        jzczLogs: filteredLogs,
        auditLogs: auditLogs,
        resources: filteredResources, 
        users: managedUsers, 
        currentUser, 
        transactions: filteredTransactions,
        onSystemAdjustment,
        onSwitchTab: handleTabChange,
        units: effectiveBusinessUnits,
        meetingSamples,
        fhctzRecords,
        onSaveMeetingSample,
        systemConfig
      },
      creation: { 
        user: currentUser, 
        users: filteredUsers,
        managedUsers: managedUsers,
        resources: filteredResources, 
        logs: filteredLogs, 
        jzczLogs: filteredLogs,
        hedgeLogs: auditLogs,
        auditLogs: auditLogs,
        onLogSubmit, 
        onSwitchTab: handleTabChange,
        transactions: filteredTransactions,
        onAuditTransaction,
        onAddCircuitBreaker,
        quotaSnapshots,
        linkageResultsByMiningId,
        onRunMineralLinkage: runMineralLinkage,
        processingLogIds,
        persistWorkspaceWithOverrides,
        onPauseAutoSync: setPauseAutoSync,
        systemConfig
      },
      consumption: { 
        user: currentUser, 
        users: filteredUsers, 
        resources: filteredResources, 
        logs: auditLogs, 
        jzczLogs: filteredLogs.filter(l => !isDynamicCostLog(l)),
        dtcbLogs: auditLogs.filter(l => isDynamicCostLog(l) || l.confirmationType === '消耗确权' || l.confirmationType === '手动确权'),
        onLogSubmit: onConsumptionSubmit,
        persistWorkspaceWithOverrides,
        updateLastSyncedFingerprint,
        systemConfig
      },
      audit: { 
        user: currentUser, 
        logs: auditLogs, 
        users: filteredUsers,
        resources: filteredResources,
        onAudit: processAudit,
        onRevokeConsumeSuccess: handleRevokeConsumeSuccess,
        processingLogIds,
        onDeleteLog,
        systemConfig,
        onRefreshWorkspace: async () => {
          const data = await fetchWorkspaceData();
          if (!data) {
            throw new Error('工作区刷新返回为空');
          }
          const fingerprintOverrides: Record<string, any> = {
            systemLogsLength: Math.max(systemLogs.length, latestSystemLogsLenRef.current),
          };
          if (data.logs || data.dtcb) {
            const rawCombined = [...(data.logs || []), ...(data.dtcb || [])];
            const combined = rawCombined
              .filter((l: any) => l !== null && l !== undefined && !l.deleted && l.deleted !== 1)
              .map((l: any) => ({
                ...l,
                month: l.month || getLocalMonthString(l.timestamp),
                businessDate: l.businessDate || getLocalDateString(l.timestamp),
                rawAmount: l.rawAmount ?? l.amount ?? 0,
                dynamicCost: l.dynamicCost ?? 0,
                netValue: l.netValue ?? 0,
              }));
            setLogs(combined);
            fingerprintOverrides.logs = combined;
          }
          if (data.transactions) {
            setTransactions(data.transactions);
            fingerprintOverrides.transactions = data.transactions;
          }
          if (data.miningResources) {
            const calibrated = calibrateMiningResources(data.miningResources);
            setMiningResources(calibrated);
            fingerprintOverrides.miningResources = calibrated;
          }
          if (data.acceptanceRecords) {
            setAcceptanceRecords(data.acceptanceRecords);
            fingerprintOverrides.acceptanceRecords = data.acceptanceRecords;
          }
          const refreshedFhctz = data.fhctz ?? data.dividendPoolAdjustments;
          if (Array.isArray(refreshedFhctz)) {
            setFhctzRecords(refreshedFhctz);
          }

          const currentUnits = jydyUnits.map(u => u.name);
          if (data.managedUsers) {
            const mappedUsers = data.managedUsers.map((u: any) => ({
              ...u,
              category: u.category === '统筹水库管理员' ? '水库管理员' : u.category,
              center: resolveBusinessUnitName(u.center, currentUnits) || u.center,
            }));
            setManagedUsers(mappedUsers);
            fingerprintOverrides.users = mappedUsers;
          }
          updateLastSyncedFingerprint(fingerprintOverrides);
        }
      },
      transactions: { 
        currentUser, 
        users: filteredUsers, 
        managerUsers: managedUsers,
        managerCandidates: managedUsers,
        resources: filteredResources, 
        allResources: miningResources,
        transactions: filteredTransactions, 
        logs: auditLogs,
        jzczLogs: filteredLogs,
        onSubmitTransaction,
        onAuditTransaction,
        onUpdateResource,
        onLogSubmit,
        circuitBreakers: filteredCircuitBreakers,
        onAddCircuitBreaker,
        onRecoverCircuitBreaker,
        units: effectiveBusinessUnits,
        persistWorkspaceNow,
        persistWorkspaceWithOverrides,
        systemConfig
      },
      resources: { 
        user: currentUser, 
        resources: filteredResources,
        logs: auditLogs,
        dtcbLogs: auditLogs.filter(l => isDynamicCostLog(l)),
        transactions: filteredTransactions,
        managedUsers: managedUsers,
        onAddResource,
        onAddResources,
        onUpdateResource,
        onDeleteResource,
        units: effectiveBusinessUnits,
        systemConfig
      },
      reservoir: { 
        logs: filteredLogs,
        auditLogs: auditLogs,
        resources: filteredResources,
        users: filteredUsers,
        transactions: filteredTransactions,
        fhctzRecords,
        units: effectiveBusinessUnits,
        currentUser,
        systemConfig
      },
      evaluation: { 
        users: filteredUsers, 
        logs: auditLogs,
        auditLogs: auditLogs, 
        resources: filteredResources, 
        currentTime,
        onFilterMonthChange: setFilterMonth,
        currentUser: currentUser
      },
      distribution: { 
        logs: auditLogs, 
        users: filteredUsers, 
        currentUser, 
        transactions: filteredTransactions, 
        resources: filteredResources, 
        onSubmitTransaction,
        acceptanceRecords,
        systemConfig
      },
      account: { currentUser, logs: auditLogs, transactions: filteredTransactions, resources: filteredResources, users: filteredUsers, systemConfig },
      collectors: { 
        mode: 'collectors' as const,
        user: currentUser,
        users: filteredUsers, 
        onUpdateUsers,
        onUpdatePassword,
        onClearTestData,
        jydyUnits: jydyUnits,
        onUpdateJydyUnits: setJydyUnits,
        persist: persistWorkspaceWithOverrides,
        allLogs: auditLogs,
        onAppendLog: (log: ValueCreationLog) => {
          setLogs(prev => {
            const next = [...prev, log];
            persistWorkspaceWithOverrides({ logs: next });
            return next;
          });
        }
      },
      personnel: { 
        mode: 'accounts' as const,
        user: currentUser,
        users: filteredUsers, 
        onUpdateUsers,
        onUpdatePassword,
        onClearTestData,
        jydyUnits: jydyUnits,
        onUpdateJydyUnits: setJydyUnits,
        persist: persistWorkspaceWithOverrides,
        allLogs: auditLogs,
        onAppendLog: (log: ValueCreationLog) => {
          setLogs(prev => {
            const next = [...prev, log];
            persistWorkspaceWithOverrides({ logs: next });
            return next;
          });
        }
      }
    };
  }, [filteredLogs, auditLogs, filteredResources, filteredUsers, managedUsers, miningResources, jydyUnits, transactions, currentUser, currentTime, logs,
       onSystemAdjustment, onLogSubmit, onConsumptionSubmit, processAudit, onSubmitTransaction, 
       onAuditTransaction, onAddResource, onAddResources, onUpdateResource, onDeleteResource, onUpdateUsers, onClearTestData,
       circuitBreakers, onAddCircuitBreaker, onRecoverCircuitBreaker, persistWorkspaceWithOverrides, updateLastSyncedFingerprint,
       linkageResultsByMiningId, runMineralLinkage, fhctzRecords]);

  const components = useMemo(() => {
    if (!currentUser) return {} as any;
    return {
      kanban: <Dashboard {...tabProps.kanban} />,
      creation: <ValueCreation {...tabProps.creation} />,
      consumption: <DynamicConsumption {...tabProps.consumption} />,
      audit: <Auditing {...tabProps.audit} />,
      transactions: <InternalTransactions {...tabProps.transactions} />,
      resources: <ResourceManagement {...tabProps.resources} />,
      reservoir: <Reservoir {...tabProps.reservoir} />,
      evaluation: <Evaluation {...tabProps.evaluation} />,
      distribution: <Distribution {...tabProps.distribution} />,
      account: <MyAccount {...tabProps.account} />,
      'mobile-account': (
        <MobileAccount
          onNavigate={(path) => {
            if (path.includes('dynamic-consumption')) {
              handleTabChange('consumption');
            }
          }}
        />
      ),
      collectors: <PersonnelPool {...tabProps.collectors} />,
      personnel: <PersonnelPool {...tabProps.personnel} />,
      instructions: <SystemInstructions />
    };
  }, [tabProps, currentUser, handleTabChange]);

  const renderContent = () => {
    if (!currentUser) return null;
    return components[activeTab] || components.kanban;
  };

  const handleLoginSuccess = React.useCallback((loggedInUser: User) => {
    setCurrentUser(loggedInUser);
  }, []);

  if (!currentUser) {
    return (
      <>
        <Toaster position="top-center" richColors />
        <Watermark user={null} fallbackText="内部资料，请勿外传" fontSize={16} rotate={-30} opacity={0.12} />
        <Login onLogin={handleLoginSuccess} onAuthenticate={onAuthenticate} />
      </>
    );
  }

  return (
    <div className="flex h-screen bg-slate-900 text-white overflow-hidden font-sans relative">
        <Toaster position="top-center" richColors />
      
      {/* 全局底层水印 */}
      <Watermark user={currentUser} fontSize={16} rotate={-30} opacity={0.14} />

      {/* Mobile Overlay */}
      {isMobileMenuOpen && (
        <div 
          className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[60] lg:hidden"
          onClick={() => setIsMobileMenuOpen(false)}
        ></div>
      )}

      {/* 1. 左侧边栏完全固定，不滚动，保持现有内容、结构、样式不变 */}
      <div className={`fixed inset-y-0 left-0 z-[70] transform transition-transform duration-300 lg:relative lg:translate-x-0 shrink-0 h-screen overflow-hidden ${isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <Sidebar 
          user={currentUser} 
          activeTab={activeTab} 
          auditPendingBadgeCount={auditPendingCounts.totalPendingCount}
          setActiveTab={handleTabChange}
          onUpdateAvatar={(avatarUrl) => {
            const updatedUser = { ...currentUser, avatar: avatarUrl };
            setCurrentUser(updatedUser);
            setManagedUsers(prev => prev.map(u => u.id === updatedUser.id ? updatedUser : u));
          }}
        />
      </div>

      {/* 2. 右侧内容区作为唯一滚动容器 */}
      <main 
        ref={mainScrollRef} 
        className="flex-1 h-screen overflow-y-auto custom-scrollbar bg-slate-50 text-slate-900 relative flex flex-col justify-between"
      >
        {/* 3 & 5. 顶部的模块标题栏使用 sticky top-0 z-100 背景不透明，滚动时吸顶，切换模块时内容更新 */}
        <header 
          className="sticky top-0 z-[100] bg-white border-b border-slate-200/90 shadow-xs flex items-center justify-between px-4 md:px-8 py-2.5 shrink-0"
        >
          <div className="flex items-center gap-3 min-w-0">
             <button 
               onClick={() => setIsMobileMenuOpen(true)}
               className="p-2 hover:bg-slate-100 rounded-xl lg:hidden text-slate-600 shrink-0"
               title="打开导航菜单"
             >
               <span className="text-xl">☰</span>
             </button>

             <div className="flex items-center gap-2.5 min-w-0">
               <div className="p-1.5 bg-slate-900 rounded-lg flex items-center justify-center text-white text-base leading-none shrink-0">
                 <span>{activeModuleMeta.icon}</span>
               </div>
               <h2
                 className="font-bold text-slate-900 tracking-tight text-base md:text-lg truncate"
                 title={activeModuleMeta.title}
               >
                 {activeModuleMeta.title}
               </h2>
             </div>
          </div>
          
          <div className="flex items-center gap-1.5 md:gap-3 shrink-0">
            {(activeTab === 'account' || activeTab === 'mobile-account') && (
              <button
                onClick={() => handleTabChange(activeTab === 'mobile-account' ? 'account' : 'mobile-account')}
                className="text-blue-600 hover:text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 font-semibold text-xs flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg transition-colors"
                title={activeTab === 'mobile-account' ? '切换回桌面版我的帐户' : '切换到移动版我的帐户'}
              >
                <span>{activeTab === 'mobile-account' ? '💻' : '📱'}</span>
                <span>{activeTab === 'mobile-account' ? '桌面版' : '移动版'}</span>
              </button>
            )}
            <SystemAnnouncement currentUser={currentUser} onSystemLog={(action, details) => addSystemLog(action, details)} />
            <span className="h-4 w-px bg-slate-200 hidden sm:inline"></span>
            <button 
              onClick={() => setIsChangePasswordModalOpen(true)}
              className="text-slate-600 hover:text-slate-900 font-medium text-xs flex items-center gap-1.5 px-2 py-1.5 rounded-lg hover:bg-slate-100 transition-colors"
              title="修改当前账号登录密码"
            >
              <span>🔑</span>
              <span className="hidden md:inline">修改密码</span>
            </button>
            <button 
              onClick={handleLogout}
              className="text-slate-600 hover:text-slate-900 font-medium text-xs flex items-center gap-1.5 px-2 py-1.5 rounded-lg hover:bg-slate-100 transition-colors"
              title="安全退出系统"
            >
              <span>🚪</span>
              <span className="hidden md:inline">退出登录</span>
            </button>
          </div>
        </header>

        {/* 4. 下方内容卡片整体替换为对应模块的卡片 */}
        <div className={`w-full py-3 sm:py-4 md:py-4 lg:py-5 space-y-3 md:space-y-4 flex-1 ${
          activeTab === 'account' 
            ? 'px-4 lg:px-6' 
            : 'px-2.5 sm:px-3.5 md:px-4 lg:px-4'
        }`}>
          <ErrorBoundary>
            {renderContent()}
          </ErrorBoundary>
        </div>

        {/* 页面底部 */}
        <SiteFooter onOpenLegal={handleOpenLegal} className="border-t border-slate-200/60 bg-white/40 mt-8 pt-4 pb-8 shrink-0" />
      </main>
      <ChangePasswordModal 
        isOpen={isChangePasswordModalOpen}
        onClose={() => setIsChangePasswordModalOpen(false)}
        onUpdate={(oldPassword, newPassword) => onUpdatePassword(currentUser.id, newPassword, oldPassword, false)}
      />
      <LegalOverlay
        isOpen={isLegalOpen}
        onClose={() => setIsLegalOpen(false)}
        defaultTab={legalTab}
      />
      <CityGuardianModal state={modalState} onClose={closeModal} />
    </div>
  );
};

const App: React.FC = () => {
  return (
    <TermsProvider>
      <AppContent />
    </TermsProvider>
  );
};

export default App;

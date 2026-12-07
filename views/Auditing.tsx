import React, { useState, useMemo, useEffect, useRef } from "react";
import { useDedupe } from '../src/hooks/useDedupe';
import {
  User,
  Role,
  ValueCreationLog,
  AuditStatus,
  RefineCategory,
  RefineType,
  MiningResource,
} from "../types";
import { calculateInjectedAmount, getRawInputAmount } from "@/utils/consumptionHedge";
import { aggregateMiningQuadrantsFromLogs } from "@/utils/purification";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Cell,
  PieChart,
  Pie,
  CartesianGrid,
} from "recharts";
import { Card, StatItem, Badge, ProjectStatusBadge } from "@/components/UI";
import { UI_TOKENS } from "@/constants/uiTokens";
import { CostPrivacyToggle } from "@/components/CostPrivacyToggle";
import { useCostPrivacy } from "@/hooks/useCostPrivacy";
import { PieChartCard } from "@/components/PieChartCard";
import { XLSX, exportWorkbook, buildExcelFilename } from "@/utils/excelIo";
import { formatMoney } from "@/utils/formatMoney";
import { formatConfirmationType } from "@/utils/formatters";
import { TERMINOLOGY } from "@/constants/terminology";
import { UI_LABELS } from "@/constants/uiLabels";
import { isSystemAdmin, canExportExcel, getExportButtonTitle, EXPORT_DISABLED_TOOLTIP } from "@/utils/accessControl";
import { SystemConfig } from "@/types";
import { isVirtualDeductionMiningId } from "@/utils/virtualDeduction";
import { ConsumptionAudit, AuditApiData } from "@/components/ConsumptionAudit";
import { isProjectWritable } from "@/utils/projectStatus";
import { isNonEffectiveHoursEffective } from "@/utils/employmentStatus";
import { isDynamicCostLog } from "@/utils/costCategory";
import {
  isRevenuePendingLog,
  isConsumptionPendingLog,
  isLinkedPendingLog,
  calculateAuditPendingCounts,
} from "../src/utils/auditFilter";
import { getNonEffectiveHoursDeduction } from "@/utils/nonEffectiveHours";
import { formatCollectorDisplay } from "@/utils/collector";
import { formatAuditStatusLabel } from "@/utils/statusDisplay";
import {
  getLocalDateString,
  getLocalMonthString,
  resolveLogBusinessDate,
  resolveLogBusinessMonth,
  formatSubmissionDate,
  formatSubmissionTime,
  isDateInRange,
  isLogInFilter,
} from "@/utils/dateUtils";
import { InfoTip } from "@/components/InfoTip";
import { BusinessDateFilter } from "@/components/BusinessDateFilter";
import { ChevronLeft, ChevronRight, CheckCheck, RotateCcw } from 'lucide-react';

import { fetchWorkspaceData } from "@/api/workspace";
import { fetchMineralStatusesForIds, formatMineralMirrorFields, MineralWeightEntry } from "@/api/resources";
import { revokeConsumeAudit, RevokeConsumeResponse } from "@/api/audit";
import { fetchAuditConfirmPreview, ConfirmationPreviewData } from "@/api/confirmPreview";
import { sanitizeErrorMessage, buildIdempotencyKey } from "@/api/client";
import { toast } from "sonner";
import { CityGuardianModal, useCityGuardianModal } from "@/components/CityGuardianModal";
import { ConfirmationPreviewModal } from "@/components/ConfirmationPreviewModal";
import { RevokeConsumeModal } from "@/components/RevokeConsumeModal";
import { StatementVerificationModal } from '../src/components/StatementVerificationModal';
import { useTerms } from "@/hooks/useTerms";

interface AuditingProps {
  user: User;
  logs: ValueCreationLog[];
  users: User[];
  resources: MiningResource[];
  onAudit: (logId: string, status: AuditStatus, verifiedAmount?: number, auditNotes?: string, idempotencyKey?: string) => void | Promise<void | boolean>;
  onRevokeConsumeSuccess?: (res: RevokeConsumeResponse, revokeReason: string, fallbackBillId?: string) => void;
  processingLogIds?: Set<string>;
  onRefreshWorkspace?: () => Promise<void>;
  onDeleteLog?: (logId: string) => void;
  systemConfig?: SystemConfig;
}

const Auditing: React.FC<AuditingProps> = ({
  user,
  logs,
  users,
  resources,
  onAudit,
  onRevokeConsumeSuccess,
  processingLogIds = new Set(),
  onRefreshWorkspace,
  onDeleteLog,
  systemConfig,
}) => {
  const { t } = useTerms();
  const canExport = useMemo(() => canExportExcel(user, systemConfig), [user, systemConfig]);
  const { isLocked } = useDedupe(500);
  const { modalState, showAlert, showConfirm, closeModal } = useCityGuardianModal();
  const { isCostVisible, toggleCostVisible, maskMoney, maskText } = useCostPrivacy();
  const [activeTab, setActiveTab] = useState<
    "pending" | "confirmed" | "history" | "linked" | "consumption"
  >("pending");
  const [confirmingLog, setConfirmingLog] = useState<ValueCreationLog | null>(null);
  const [revokingLog, setRevokingLog] = useState<ValueCreationLog | null>(null);
  const [isRevokingConsume, setIsRevokingConsume] = useState(false);
  const [consumptionStatusFilter, setConsumptionStatusFilter] = useState<"all" | "pending" | "confirmed">("all");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [selectedLogIds, setSelectedLogIds] = useState<Set<string>>(new Set());
  const [isStatementModalOpen, setIsStatementModalOpen] = useState(false);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [isConfirmingAudit, setIsConfirmingAudit] = useState(false);
  const [previewData, setPreviewData] = useState<ConfirmationPreviewData | null>(null);
  const [pendingAudit, setPendingAudit] = useState<{
    log: ValueCreationLog;
    verifiedAmount?: number;
    auditNotes?: string;
    attemptNonce: string;
  } | null>(null);
  const revokeAttemptNonceRef = useRef<string | null>(null);
  const isRevokingConsumeRef = useRef<boolean>(false);
  const directApproveNonceMapRef = useRef<Map<string, string>>(new Map());
  const PAGE_SIZE = 50;

  useEffect(() => {
    setCurrentPage(1);
    setSelectedLogIds(new Set());
  }, [activeTab, consumptionStatusFilter]);

  // Map ValueCreationLog (from audit list) to AuditApiData required by ConsumptionAudit
  const mappedAuditApiData = useMemo<AuditApiData | null>(() => {
    if (!confirmingLog) return null;
    
    let activeType: 'A' | 'B1' | 'B2' | 'C' | 'D' | 'FXDC' = 'A';
    if (confirmingLog.type === RefineType.NonEffectiveHours) {
      activeType = 'FXDC';
    } else if (confirmingLog.costCategory === 'D') {
      activeType = 'D';
    } else if (confirmingLog.costCategory === 'A') {
      activeType = 'A';
    } else if (confirmingLog.costCategory === 'C') {
      activeType = 'C';
    } else if (confirmingLog.costCategory === 'B') {
      if (confirmingLog.valueConsumptionMode === 'B2') {
        activeType = 'B2';
      } else {
        activeType = 'B1';
      }
    }

    const logUser = users.find(u => u.id === confirmingLog.rankId || u.userId === confirmingLog.rankId);
    const mineObj = resources.find(r => r.id === confirmingLog.miningId);

    return {
      id: confirmingLog.id,
      operatingUnit: logUser?.center || user.center || "未分配",
      miningId: confirmingLog.miningId,
      miningName: confirmingLog.costCategory === 'D' ? "中心开支·无项目列支" : (mineObj ? `选区-${mineObj.id}` : "主力生产选选厂厂"),
      type: activeType,
      basePoints: confirmingLog.amount || 0,
      calculatedValue: confirmingLog.dynamicCost || 0,
    };
  }, [confirmingLog, users, resources, user.center]);
  // 默认当前月份与自定义区间（互斥）
  const [selectedMonth, setSelectedMonth] = useState(() => getLocalMonthString());
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');

  const isVp = String(user?.category ?? '').trim().toUpperCase() === 'VP';
  const isNpcxie =
    !isVp &&
    (user.role === Role.npcxie ||
      String(user.role ?? '').trim().toLowerCase() === 'npcxie' ||
      String(user.id ?? '').trim().toLowerCase() === 'npcxie' ||
      String(user.userId ?? '').trim().toLowerCase() === 'npcxie');
  const isAdmin = isSystemAdmin(user);
  // 与生产 BE canRevokeConsumeAudit 对齐：仅 npcxie 或系统管理员（VP 一律 false，禁止用 role===npc 或 isGlobalReader 放宽）
  const canRevokeConsume = !isVp && (isNpcxie || isAdmin);

  // 仅允许撤销「已确权」的动态消耗单（dtcb，消耗确权或历史手动确权）；禁止收款确权、联动确权、已入库单
  const isRevocableConsumeLog = React.useCallback((log: ValueCreationLog | null | undefined): boolean => {
    if (!log || !isDynamicCostLog(log)) return false;
    const statusStr = String(log.status ?? '').trim();
    const isConfirmed =
      log.status === AuditStatus.Confirmed ||
      statusStr === '已确权' ||
      statusStr === 'Confirmed';
    if (!isConfirmed) return false;
    const cType = String(log.confirmationType ?? '').trim();
    if (cType === '收款确权' || cType === '联动确权' || cType === '自动确权') return false;
    return cType === '' || cType === '消耗确权' || cType === '手动确权';
  }, []);

  const formatConfirmedAtCell = (value: unknown): string => {
    if (value == null || value === '' || value === 0) return '-';
    const d = new Date(value as string | number);
    if (Number.isNaN(d.getTime())) return '-';
    return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  };

  const formatConfirmedAtExport = (value: unknown): string => {
    if (value == null || value === '' || value === 0) return '-';
    const d = new Date(value as string | number);
    if (Number.isNaN(d.getTime())) return '-';
    return d.toLocaleString();
  };

  // 根据选择的月份或业务日区间过滤日志
  const monthlyLogs = useMemo(() => {
    return logs.filter((log) => isLogInFilter(log, selectedMonth, startDate, endDate));
  }, [logs, selectedMonth, startDate, endDate]);

  // 1. 收款确权待办任务（收款类，来自价值创造组件）
  const auditTasks = useMemo(
    () => monthlyLogs.filter((log) => isRevenuePendingLog(log, user)),
    [monthlyLogs, user],
  );

  // 1.5. 联动确权任务过滤逻辑（产值类，来自价值创造组件）
  const linkedTasks = useMemo(
    () =>
      monthlyLogs.filter((log) => {
        return (
          log.category === RefineCategory.Value &&
          !isDynamicCostLog(log) &&
          (log.status === AuditStatus.Pending || log.status === AuditStatus.Confirmed)
        );
      }),
    [monthlyLogs],
  );

  // 1.5b. 仅待确权的联动任务（用于待办指标统计）
  const linkedPendingTasks = useMemo(
    () => monthlyLogs.filter((log) => isLinkedPendingLog(log)),
    [monthlyLogs],
  );

  // 1.6. 已确权任务过滤逻辑 (只包含 jzcz 确权记录：已确权与入库，不混入 dtcb 消耗/成本审计记录)
  const confirmedTasks = useMemo(
    () =>
      monthlyLogs.filter((log) => {
        const isJzcz = !isDynamicCostLog(log);
        const isConfirmedOrApproved = log.status === AuditStatus.Confirmed || log.status === AuditStatus.Approved;
        return isJzcz && isConfirmedOrApproved;
      }),
    [monthlyLogs],
  );

  // 1.7. 待确权消耗待办（仅 Pending，用于待办角标计数）
  const consumptionTasks = useMemo(
    () => monthlyLogs.filter((log) => isConsumptionPendingLog(log)),
    [monthlyLogs],
  );

  // 1.7b. 「消耗确权」列表数据：展示待确权 + 已确权（支持 npcxie 对已确权单据执行撤销确权），按状态筛选
  const consumptionDisplayTasks = useMemo(() => {
    const base = monthlyLogs.filter((log) => {
      if (!isDynamicCostLog(log)) return false;
      const statusStr = String(log.status ?? '').trim();
      const isPending = log.status === AuditStatus.Pending || statusStr === '待确权' || statusStr === 'Pending';
      const isConfirmed = log.status === AuditStatus.Confirmed || statusStr === '已确权' || statusStr === 'Confirmed';
      if (consumptionStatusFilter === "pending") return isPending;
      if (consumptionStatusFilter === "confirmed") return isConfirmed;
      return isPending || isConfirmed;
    });
    // 待确权优先排前，已确权排后，同组按时间倒序
    return [...base].sort((a, b) => {
      const aPending = a.status === AuditStatus.Pending ? 0 : 1;
      const bPending = b.status === AuditStatus.Pending ? 0 : 1;
      if (aPending !== bPending) return aPending - bPending;
      return (b.timestamp || 0) - (a.timestamp || 0);
    });
  }, [monthlyLogs, consumptionStatusFilter]);

  // 首次进入组件时：根据待办优先级自动锁定默认 Tab（收款 > 消耗 > 联动）
  const hasInitializedTabRef = React.useRef(false);
  useEffect(() => {
    if (!hasInitializedTabRef.current && logs.length > 0) {
      hasInitializedTabRef.current = true;
      if (auditTasks.length > 0) {
        setActiveTab("pending");
      } else if (consumptionTasks.length > 0) {
        setActiveTab("consumption");
      } else if (linkedPendingTasks.length > 0) {
        setActiveTab("linked");
      }
    }
  }, [auditTasks.length, consumptionTasks.length, linkedPendingTasks.length, logs.length]);

  // 操作反馈与高亮行控制
  const [lastTouchedLogIds, setLastTouchedLogIds] = useState<Set<string>>(new Set());

  const triggerRowHighlight = React.useCallback((logIds: string[]) => {
    if (!logIds || logIds.length === 0) return;
    setLastTouchedLogIds(new Set(logIds));
    const timer = setTimeout(() => {
      setLastTouchedLogIds(new Set());
    }, 3000);

    setTimeout(() => {
      const el = document.getElementById(`audit-row-${logIds[0]}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }, 100);

    return () => clearTimeout(timer);
  }, []);

  // 2. 历史记录过滤逻辑
  const historyTasks = useMemo(() => {
    return monthlyLogs
      .filter((log) => isDynamicCostLog(log))
      .reverse();
  }, [monthlyLogs]);

  const paginatedHistoryTasks = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return historyTasks.slice(start, start + PAGE_SIZE);
  }, [historyTasks, currentPage]);

  const paginatedConsumptionTasks = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return consumptionDisplayTasks.slice(start, start + PAGE_SIZE);
  }, [consumptionDisplayTasks, currentPage]);

  // 列表与导出 C 权 / B2 权：按 miningId 去重读取 GET /api/minerals/:id/status（同一矿只请求一次）
  const [mineralStatusMap, setMineralStatusMap] = useState<Record<string, MineralWeightEntry>>({});
  const fetchedMiningIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (activeTab !== "history" && activeTab !== "consumption") return;
    const visibleRows = activeTab === "history" ? paginatedHistoryTasks : paginatedConsumptionTasks;
    const miningIds = visibleRows.map((row) => row?.miningId);
    let cancelled = false;
    fetchMineralStatusesForIds(miningIds, fetchedMiningIdsRef.current)
      .then((fetched) => {
        if (cancelled || Object.keys(fetched).length === 0) return;
        setMineralStatusMap((prev) => ({ ...prev, ...fetched }));
      })
      .catch(() => {
        // 静默忽略，缺失时展示「—」
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, paginatedHistoryTasks, paginatedConsumptionTasks]);

  const paginatedConfirmedTasks = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return confirmedTasks.slice(start, start + PAGE_SIZE);
  }, [confirmedTasks, currentPage]);

  const paginatedAuditTasks = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return auditTasks.slice(start, start + PAGE_SIZE);
  }, [auditTasks, currentPage]);

  const paginatedLinkedTasks = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return linkedTasks.slice(start, start + PAGE_SIZE);
  }, [linkedTasks, currentPage]);

  // 可批量确权的单据列表（根据当前 Tab 区分 收款待办 与 消耗待办）
  const pendingConfirmableTasks = useMemo(() => {
    const sourceTasks = activeTab === "consumption" ? consumptionTasks : auditTasks;
    return sourceTasks.filter(
      (log) =>
        log.status === AuditStatus.Pending &&
        !processingLogIds.has(log.id) &&
        (log.miningId === 'SYSTEM_DEDUCTION' ||
          log.costCategory === 'D' ||
          log.type === RefineType.NonEffectiveHours ||
          isProjectWritable(resources.find((r) => r.id === log.miningId)))
    );
  }, [activeTab, consumptionTasks, auditTasks, processingLogIds, resources]);

  // 当前待处理任务分页列表（根据当前 Tab 区分 收款待办 与 消耗待办）
  const currentPaginatedTasks = useMemo(() => {
    if (activeTab === "consumption") return paginatedConsumptionTasks;
    if (activeTab === "pending") return paginatedAuditTasks;
    return [];
  }, [activeTab, paginatedConsumptionTasks, paginatedAuditTasks]);

  // 当前分页是否已全部勾选
  const isAllSelected = useMemo(() => {
    if (currentPaginatedTasks.length === 0) return false;
    return currentPaginatedTasks.every(log => selectedLogIds.has(log.id));
  }, [currentPaginatedTasks, selectedLogIds]);

  const toggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedLogIds(prev => {
        const next = new Set(prev);
        currentPaginatedTasks.forEach(log => next.delete(log.id));
        return next;
      });
    } else {
      setSelectedLogIds(prev => {
        const next = new Set(prev);
        currentPaginatedTasks.forEach(log => {
          if (log.status === AuditStatus.Pending) {
            next.add(log.id);
          }
        });
        return next;
      });
    }
  };

  const toggleSelectLog = (logId: string) => {
    setSelectedLogIds(prev => {
      const next = new Set(prev);
      if (next.has(logId)) {
        next.delete(logId);
      } else {
        next.add(logId);
      }
      return next;
    });
  };

  // 3. 汇总数据计算逻辑
  const summaryData = useMemo(() => {
    const approved = monthlyLogs.filter(
      (l) => l.status === AuditStatus.Approved,
    );

    // 毛产出 (amount > 0)
    const grossValue = approved
      .filter((l) => l.amount > 0)
      .reduce((acc, curr) => acc + curr.netValue, 0);
    // 动态消耗 isDynamicCostLog
    const totalConsumption = approved.reduce(
      (acc, curr) =>
        acc +
        (isDynamicCostLog(curr) && curr.costCategory === "C"
          ? (curr.dynamicCost || Math.abs(curr.netValue) || 0)
          : isNonEffectiveHoursEffective(curr)
          ? getNonEffectiveHoursDeduction(curr)
          : isDynamicCostLog(curr)
          ? curr.dynamicCost || 0
          : 0),
      0,
    );
    // 实际净值 (对冲后)
    const netValue = approved.reduce((acc, curr) => acc + curr.netValue, 0);

    // 非有效工时对冲总额
    const rigidDeduction = monthlyLogs
      .filter((l) => {
        if (!isNonEffectiveHoursEffective(l)) return false;
        const collector = users.find((u) => u.id === l.recordedCollectorId);
        return collector?.category !== "VP";
      })
      .reduce((acc, curr) => acc + getNonEffectiveHoursDeduction(curr), 0);

    const categoryStats = [
      {
        name: " 收款 (已确权收款)",
        value: approved
          .filter((l) => l.category === RefineCategory.Revenue && l.amount > 0)
          .reduce((acc, curr) => acc + curr.netValue, 0),
        color: "#FBBF24",
      },
      {
        name: " 产值 (已确权产值)",
        value: approved
          .filter((l) => l.category === RefineCategory.Value && l.amount > 0)
          .reduce((acc, curr) => acc + curr.netValue, 0),
        color: "#10B981",
      },
    ];

    const costStats = [
      {
        name: "A",
        value: approved
          .filter((l) => isDynamicCostLog(l) && l.costCategory === "A")
          .reduce((acc, curr) => acc + curr.dynamicCost, 0),
        color: "#F43F5E",
      },
      {
        name: "B1",
        value: approved
          .filter(
            (l) => isDynamicCostLog(l) && l.costCategory === "B" && l.valueConsumptionMode === "B1",
          )
          .reduce((acc, curr) => acc + curr.dynamicCost, 0),
        color: "#FB7185",
      },
      {
        name: "B2",
        value: approved
          .filter(
            (l) => isDynamicCostLog(l) && l.costCategory === "B" && l.valueConsumptionMode === "B2",
          )
          .reduce((acc, curr) => acc + curr.dynamicCost, 0),
        color: "#FDA4AF",
      },
      {
        name: "C",
        value: approved
          .filter((l) => isDynamicCostLog(l) && l.costCategory === "C")
          .reduce((acc, curr) => acc + (curr.dynamicCost || Math.abs(curr.netValue) || 0), 0),
        color: "#FECDD3",
      },
      {
        name: "工时对冲",
        value: approved
          .filter((l) => isNonEffectiveHoursEffective(l))
          .reduce((acc, curr) => acc + getNonEffectiveHoursDeduction(curr), 0),
        color: "#8b5cf6",
      },
    ].filter((item) => item.value > 0);

    // 按角色统计
    const roleStatsMap: Record<string, number> = {};
    approved.forEach((l) => {
      const op = users.find((u) => u.id === l.rankId);
      const roleName = op ? op.category || op.role : "未知角色";
      roleStatsMap[roleName] = (roleStatsMap[roleName] || 0) + l.netValue;
    });

    const roleStats = Object.entries(roleStatsMap)
      .map(([name, value]) => ({
        name,
        value,
        color: (name?.includes("经理") || name === 'rank')
          ? "#3B82F6"
          : name?.includes("NPC")
            ? "#8B5CF6"
            : name?.includes("责任人")
              ? "#F59E0B"
              : "#10B981",
      }))
      .sort((a, b) => b.value - a.value);

    return {
      grossValue,
      totalConsumption,
      netValue,
      rigidDeduction,
      categoryStats,
      costStats,
      roleStats,
    };
  }, [monthlyLogs, users]);

  // 4. 积分看板计算逻辑 (基于流水与矿山同源聚合 SSOT)
  const quadrants = useMemo(() => {
    const validResources = (resources || []).filter(
      (r) => !isVirtualDeductionMiningId(r.id)
    );
    const aggregated = aggregateMiningQuadrantsFromLogs(
      monthlyLogs,
      validResources,
      undefined,
      null,
      users
    );

    return {
      value: {
        pending: aggregated.value.pending,
        confirmed: aggregated.value.confirmed,
        unconfirmed: aggregated.value.unconfirmed,
        approved: aggregated.value.mined,
      },
      revenue: {
        pending: aggregated.revenue.pending,
        confirmed: aggregated.revenue.confirmed,
        unconfirmed: aggregated.revenue.unconfirmed,
        approved: aggregated.revenue.mined,
      },
    };
  }, [monthlyLogs, resources, users]);

  // 确权试算硬约束：仅消耗确权走此入口，每次单笔确权均实时请求后端只读试算接口，严禁复用/缓存申报试算结果
  const requestAuditConfirmPreview = async (
    log: ValueCreationLog,
    verifiedAmount?: number,
    auditNotes?: string,
    options?: { closeConsumptionAuditOnSuccess?: boolean }
  ) => {
    if (isPreviewLoading || isConfirmingAudit || processingLogIds.has(log.id)) return;

    const categoryLabel =
      log.type === RefineType.NonEffectiveHours
        ? 'FXDC 非有效工时对冲'
        : log.costCategory === 'B' && log.valueConsumptionMode === 'B2'
          ? 'B2类消耗'
          : log.costCategory
            ? `${log.costCategory}类消耗`
            : '动态消耗';
    const declaredAmount =
      verifiedAmount !== undefined
        ? verifiedAmount
        : (log.dynamicCost || calculateInjectedAmount(log) || log.amount || 0);

    setIsPreviewLoading(true);
    const loadingToastId = toast.loading('正在试算确权影响…');
    try {
      const preview = await fetchAuditConfirmPreview({
        logId: log.id,
        status: AuditStatus.Confirmed,
        verifiedAmount,
        auditNotes,
        fallbackMeta: {
          billNo: log.id,
          category: categoryLabel,
          amount: declaredAmount,
        },
      });
      toast.dismiss(loadingToastId);
      if (options?.closeConsumptionAuditOnSuccess) {
        setConfirmingLog(null);
      }
      setPendingAudit({
        log,
        verifiedAmount,
        auditNotes,
        attemptNonce: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      });
      setPreviewData(preview);
      setIsPreviewOpen(true);
    } catch (err: any) {
      toast.dismiss(loadingToastId);
      showAlert(`确权影响试算失败，已中止确权：${sanitizeErrorMessage(err?.message || '请稍后重试')}`);
    } finally {
      setIsPreviewLoading(false);
    }
  };

  const handleCancelAuditPreview = () => {
    if (isConfirmingAudit || isPreviewLoading) return;
    setIsPreviewOpen(false);
    setPreviewData(null);
    setPendingAudit(null);
  };

  const handleConfirmAuditPreview = async () => {
    if (!pendingAudit || isConfirmingAudit) return;
    const { log, verifiedAmount, auditNotes, attemptNonce } = pendingAudit;
    const idempotencyKey = buildIdempotencyKey('audit', log.id, 'confirmed', attemptNonce);

    setIsConfirmingAudit(true);
    try {
      const ok = await onAudit(log.id, AuditStatus.Confirmed, verifiedAmount, auditNotes, idempotencyKey);
      if (ok !== false) {
        triggerRowHighlight([log.id]);
        setIsPreviewOpen(false);
        setPreviewData(null);
        setPendingAudit(null);
      }
    } catch (err: any) {
      showAlert(`确权执行失败：${sanitizeErrorMessage(err?.message || '请稍后重试')}`);
    } finally {
      setIsConfirmingAudit(false);
    }
  };

  const handleAction = (
    log: ValueCreationLog,
    action: "approve" | "reject",
  ) => {
    if (isLocked(`action-${log.id}-${action}`)) return;

    if (action === "reject") {
      const collectorDisplay = formatCollectorDisplay(log.recordedCollectorId, users);
      const businessDateStr = resolveLogBusinessDate(log);
      const injectedAmount = calculateInjectedAmount(log);
      const rejectNonce = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

      showConfirm(
        `驳回后该记录将退出当前确权流程，可能需要重新提报。\n\n` +
        `• 申报编号：${log.id}\n` +
        `• 业务日期：${businessDateStr}\n` +
        `• 项目编号：${log.miningId}\n` +
        `• 采集主体：${collectorDisplay}\n` +
        `• 提积分额：${injectedAmount.toLocaleString()} 积分\n\n` +
        `确定驳回该笔价值提报单据？`,
        () => {
          const idempotencyKey = buildIdempotencyKey('audit', log.id, 'rejected', rejectNonce);
          void Promise.resolve(onAudit(log.id, AuditStatus.Rejected, undefined, undefined, idempotencyKey)).then((ok) => {
            if (ok !== false) {
              triggerRowHighlight([log.id]);
            }
          });
        },
        undefined,
        '确认驳回',
        '取消'
      );
      return;
    }

    // 仅消耗确权（含 FXDC / A / B1 / B2 / C / D 等，不依赖 activeTab）走两段式试算预览
    if (isDynamicCostLog(log) || log.type === RefineType.NonEffectiveHours) {
      void requestAuditConfirmPreview(log);
      return;
    }

    // 收款确权等非消耗单据不调试算、不弹试算窗，直接走 onAudit（带稳定 ASCII 幂等键，同单重试复用 attemptNonce）
    if (processingLogIds.has(log.id)) return;
    let approveNonce = directApproveNonceMapRef.current.get(log.id);
    if (!approveNonce) {
      approveNonce = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      directApproveNonceMapRef.current.set(log.id, approveNonce);
    }
    const approveKey = buildIdempotencyKey('audit', log.id, 'confirmed', approveNonce);
    void Promise.resolve(onAudit(log.id, AuditStatus.Confirmed, undefined, undefined, approveKey)).then((ok) => {
      if (ok !== false) {
        directApproveNonceMapRef.current.delete(log.id);
        triggerRowHighlight([log.id]);
      }
    });
  };

  const handleBatchConfirm = () => {
    // 禁止跳过试算静默批量确权；同时明确区分消耗与收款口径
    showAlert('暂不开放批量确权：消耗须逐笔试算后再确权，收款可单笔直接确权。');
  };

  // 撤销消耗确权：前端仅负责传参（billId/logId, revokeReason）+ 幂等键，严禁在前端做冲销计算
  const handleConfirmRevokeConsume = async (revokeReason: string) => {
    if (!canRevokeConsume || !revokingLog || isRevokingConsume || isRevokingConsumeRef.current) return;
    if (!isRevocableConsumeLog(revokingLog)) {
      showAlert('当前单据不符合撤销确权条件（仅支持已确权的动态消耗单据）。');
      return;
    }
    const cleanedReason = String(revokeReason ?? '').trim();
    if (cleanedReason.length < 3) {
      showAlert('撤销原因至少填写 3 个字，请补充后再提交。');
      return;
    }
    const targetLog = revokingLog;
    const safeTargetId = String(targetLog.id ?? '').trim();
    if (!safeTargetId) {
      showAlert('单据编号异常，无法执行撤销确权。');
      return;
    }
    // 同一次撤销（含失败重试与连点）复用同一 Idempotency-Key；仅在成功或取消重开后重置
    if (!revokeAttemptNonceRef.current) {
      revokeAttemptNonceRef.current = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
    const idempotencyKey = buildIdempotencyKey('revoke-consume', safeTargetId, 'revoke', revokeAttemptNonceRef.current);

    isRevokingConsumeRef.current = true;
    setIsRevokingConsume(true);
    const toastId = toast.loading('正在执行撤销确权与安全冲销…');
    try {
      const result = await revokeConsumeAudit(safeTargetId, cleanedReason, { idempotencyKey });
      toast.dismiss(toastId);
      revokeAttemptNonceRef.current = null;

      // 优先以服务端回传的权威字段更新界面状态（严禁在前端重算对冲或矿山权重）
      if (onRevokeConsumeSuccess) {
        onRevokeConsumeSuccess(result, cleanedReason, safeTargetId);
      }

      // 若服务端未返回 recalibratedLogs，则自动拉取工作区；刷新失败时不回滚已落库的待确权状态
      const hasRecalibratedLogs = Array.isArray(result?.recalibratedLogs) && result.recalibratedLogs.length > 0;
      let refreshFailed = false;
      if (!hasRecalibratedLogs && onRefreshWorkspace) {
        try {
          await onRefreshWorkspace();
        } catch {
          refreshFailed = true;
        }
      }

      setRevokingLog(null);
      triggerRowHighlight([safeTargetId]);

      const displayId = safeTargetId ? (safeTargetId.startsWith('#') ? safeTargetId : `#${safeTargetId}`) : '#—';
      const rawTrailId = result?.auditTrailId;
      const normalizedTrailId =
        rawTrailId !== null && rawTrailId !== undefined ? String(rawTrailId).trim() : '';
      const auditTrailId =
        normalizedTrailId &&
        normalizedTrailId.toLowerCase() !== 'undefined' &&
        normalizedTrailId.toLowerCase() !== 'null'
          ? normalizedTrailId
          : '';
      const messageLines = [
        `单据 ${displayId} 已退回待确权，相关个人成本包、历史欠产包及项目 B2 权重对冲已由服务端重算完成。`,
      ];
      if (auditTrailId) {
        messageLines.push(`• 审计流水号：${auditTrailId}`);
      }
      if (refreshFailed) {
        messageLines.push('• 提示：单据已退回待确权，但工作区自动刷新未完成，请手动点击「刷新」核对最新数据。');
      }
      showAlert(messageLines.join('\n\n'));
    } catch (err: any) {
      toast.dismiss(toastId);
      const rawErrMsg = String(err?.message || err?.data?.message || err?.data?.error || '请稍后重试').trim();
      showAlert(`撤销确权失败：${sanitizeErrorMessage(rawErrMsg)}`);
    } finally {
      isRevokingConsumeRef.current = false;
      setIsRevokingConsume(false);
    }
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      if (onRefreshWorkspace) {
        await onRefreshWorkspace();
      } else {
        await fetchWorkspaceData();
      }
      toast.success("已成功从数据库/工作区拉取最新确权数据");
    } catch (err) {
      toast.error("拉取工作区数据失败，请检查网络连接");
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleCheckInventory = () => {
    toast.info("【说明】入库检查为合规与指标逻辑校验，非数据库写库指令。");
  };

  const exportToExcel = async () => {
    if (!canExport) {
      toast.error(EXPORT_DISABLED_TOOLTIP);
      return;
    }
    const sourceRows = (() => {
      switch (activeTab) {
        case "pending":
          return auditTasks;
        case "linked":
          return linkedTasks;
        case "consumption":
          return consumptionDisplayTasks;
        case "confirmed":
          return confirmedTasks;
        default:
          return historyTasks;
      }
    })();

    let exportStatusMap = mineralStatusMap;
    if (activeTab === "history" || activeTab === "consumption") {
      try {
        const fetched = await fetchMineralStatusesForIds(
          sourceRows.map((row) => row?.miningId),
          fetchedMiningIdsRef.current,
        );
        if (Object.keys(fetched).length > 0) {
          exportStatusMap = { ...mineralStatusMap, ...fetched };
          setMineralStatusMap(exportStatusMap);
        }
      } catch {
        // 静默忽略，缺失显示「—」
      }
    }

    const dataToExport = sourceRows.map((log) => {
      if (activeTab === "history" || activeTab === "consumption") {
        const { cWeightNum, cWeightValue, b2WeightValue, revLimitStr, valLimitB2Str } = formatMineralMirrorFields(log, resources, exportStatusMap);
        
        return {
          '申报编号': log.id,
          '提报日期': resolveLogBusinessDate(log),
          '提报时间': formatSubmissionTime(log.timestamp),
          '项目编号': log.miningId,
          '采集主体': formatCollectorDisplay(log.recordedCollectorId, users),
          '经营单元': users.find(u => u.id === log.rankId)?.center || "未分配",
          '非效对冲': (log.type === RefineType.NonEffectiveHours || isNonEffectiveHoursEffective(log)) ? getNonEffectiveHoursDeduction(log) : '-',
          'A': (isDynamicCostLog(log) && log.costCategory === 'A') ? log.dynamicCost : '-',
          'C积分': (isDynamicCostLog(log) && log.costCategory === 'C') ? log.dynamicCost : '-',
          'C权': cWeightNum !== undefined && cWeightNum < 0.8 ? `${cWeightValue} (低)` : cWeightValue,
          '款初/款当': revLimitStr,
          'B1': (isDynamicCostLog(log) && log.costCategory === 'B' && log.valueConsumptionMode === 'B1') ? log.dynamicCost : '-',
          'B2积分': (isDynamicCostLog(log) && log.costCategory === 'B' && log.valueConsumptionMode === 'B2') ? log.dynamicCost : '-',
          'B2权': b2WeightValue,
          '产初/产当 ': valLimitB2Str,
          '确权日期': formatConfirmedAtExport(log.confirmedAt),
          '确权状态': log.status === AuditStatus.Approved ? '入库' : log.status
        };
      } else {
        return {
          编号: log.id,
          业务日期: resolveLogBusinessDate(log),
          确权日期: formatConfirmedAtExport(log.confirmedAt),
          提交日期: formatSubmissionDate(log.timestamp),
          类别: log.type,
          项目编号: log.miningId,
          确权类型: formatConfirmationType(log),
          申请角色: log.rankId,
          采集主体: formatCollectorDisplay(log.recordedCollectorId, users),
          [activeTab === "linked" ? "输入产值" : (activeTab === "pending" ? "输入收款" : "输入数值")]: getRawInputAmount(log),
          注入积分: calculateInjectedAmount(log),
          A: (isDynamicCostLog(log) && log.costCategory === "A") ? log.dynamicCost : 0,
          B1:
            (isDynamicCostLog(log) && log.costCategory === "B" && log.valueConsumptionMode === "B1")
              ? log.dynamicCost
              : 0,
          B2:
            (isDynamicCostLog(log) && log.costCategory === "B" && log.valueConsumptionMode === "B2")
              ? log.dynamicCost
              : 0,
          消耗分类: isDynamicCostLog(log) ? (log.costCategory || "N/A") : "-",
          [activeTab === "pending" ? "收款包" : (activeTab === "linked" ? "产兑包" : "收款包/产兑包")]: log.netValue,
          状态: log.status === AuditStatus.Approved ? '入库' : log.status,
        };
      }
    });

    const worksheet = XLSX.utils.json_to_sheet(dataToExport);
    const workbook = XLSX.utils.book_new();
    const sheetName =
      activeTab === "pending"
        ? "收款确权记录"
        : activeTab === "consumption"
          ? "消耗确权记录"
          : activeTab === "linked"
            ? "联动确权记录"
            : activeTab === "confirmed"
              ? "已确权记录"
              : "成本审计记录";
    XLSX.utils.book_append_sheet(
      workbook,
      worksheet,
      sheetName,
    );
    exportWorkbook(
      workbook,
      buildExcelFilename(sheetName, selectedMonth)
    );
  };

  return (
    <div className="w-full space-y-4 md:space-y-6 lg:space-y-8 animate-in fade-in duration-500 pb-6">
      <ConsumptionAudit 
        isOpen={!!confirmingLog}
        onClose={() => setConfirmingLog(null)}
        auditData={mappedAuditApiData}
        onConfirm={async (_id, finalConfirmedValue, auditNotes) => {
          if (!confirmingLog) return false;
          await requestAuditConfirmPreview(confirmingLog, finalConfirmedValue, auditNotes, {
            closeConsumptionAuditOnSuccess: true,
          });
          return false;
        }}
      />
      <ConfirmationPreviewModal
        isOpen={isPreviewOpen}
        scene="audit_confirm"
        data={previewData}
        loading={isPreviewLoading}
        confirming={isConfirmingAudit}
        onCancel={handleCancelAuditPreview}
        onConfirm={handleConfirmAuditPreview}
      />
      <RevokeConsumeModal
        isOpen={!!revokingLog}
        target={
          revokingLog
            ? {
                id: String(revokingLog.id ?? ''),
                miningId: revokingLog.miningId,
                collectorDisplay: formatCollectorDisplay(revokingLog.recordedCollectorId, users),
                amount: Math.abs(Math.round(Number(revokingLog.dynamicCost || revokingLog.amount || 0))),
              }
            : null
        }
        submitting={isRevokingConsume}
        onCancel={() => {
          if (!isRevokingConsume && !isRevokingConsumeRef.current) {
            revokeAttemptNonceRef.current = null;
            setRevokingLog(null);
          }
        }}
        onConfirm={handleConfirmRevokeConsume}
        onValidationError={(msg) => showAlert(msg)}
      />
      <CityGuardianModal state={modalState} onClose={closeModal} />
      <StatementVerificationModal 
        isOpen={isStatementModalOpen}
        onClose={() => setIsStatementModalOpen(false)}
        onSuccessRefresh={handleRefresh}
      />
      {/* 待办中枢指标与当前采集主体上下文栏 */}
      <div className="flex flex-wrap items-center gap-2.5 bg-slate-900 text-white px-4 md:px-5 py-3 rounded-2xl shadow-xs border border-slate-800">
        <div className="flex items-center space-x-2 mr-1">
          <span className="text-xs font-semibold text-slate-300">
            {t('collector', '采集主体')}：{formatCollectorDisplay(user)}
          </span>
          <InfoTip 
            title={`${t('revenue_audit', '收款确权')}流转规则`} 
            content={`已确权${t('revenue', '收款')}：在${t('value_audit', '价值确权')}中由 npcxie 手动确认后转为已确权${t('revenue', '收款')}。自动${t('status_approved', '入库')}：已确权${t('revenue', '收款')} = 已确权${t('production_value', '产值')} = ${t('revenue_initial', '款初')} = ${t('value_initial', '产初')}，满90天储期后自动${t('status_approved', '入库')}。`} 
          />
        </div>
        <span className="h-3.5 w-px bg-slate-700 hidden sm:inline"></span>
        <div className="flex items-center space-x-1.5 px-3 py-1 rounded-xl bg-slate-800 border border-slate-700/80 text-xs">
          <span className="text-slate-400">{t('revenue', '收款')}待办:</span>
          <span className={`font-mono font-bold ${auditTasks.length > 0 ? 'text-blue-400' : 'text-slate-300'}`}>{auditTasks.length} 笔</span>
        </div>
        <div className="flex items-center space-x-1.5 px-3 py-1 rounded-xl bg-slate-800 border border-slate-700/80 text-xs">
          <span className="text-slate-400">{t('linked_audit', '联动')}待办:</span>
          <span className={`font-mono font-bold ${linkedPendingTasks.length > 0 ? 'text-emerald-400' : 'text-slate-300'}`}>{linkedPendingTasks.length} 笔</span>
        </div>
        <div className="flex items-center space-x-1.5 px-3 py-1 rounded-xl bg-slate-800 border border-slate-700/80 text-xs">
          <span className="text-slate-400">{t('dynamic_consumption', '消耗')}待办:</span>
          <span className={`font-mono font-bold ${consumptionTasks.length > 0 ? 'text-rose-400' : 'text-slate-300'}`}>{consumptionTasks.length} 笔</span>
        </div>
        <div className="ml-auto text-xs font-mono font-bold text-slate-400">
          待办合计 <span className="text-white text-sm font-bold underline decoration-rose-500 decoration-2">{auditTasks.length + linkedPendingTasks.length + consumptionTasks.length}</span> 笔
        </div>
      </div>

      {/* 标签切换栏 */}
      <div className="bg-white p-2 rounded-2xl shadow-sm border border-slate-100 flex items-center justify-between">
        <div className="flex flex-wrap bg-slate-100 p-1.5 rounded-2xl border border-slate-200 shadow-inner gap-1">
            <button
              onClick={() => setActiveTab("pending")}
              title={`查看待处理${t('revenue_audit', '收款确权')}任务`}
              className={`px-4 md:px-5 py-2.5 rounded-xl text-xs md:text-sm font-bold transition-all flex items-center space-x-2 ${activeTab === "pending" ? "bg-white text-slate-900 shadow-sm border border-slate-200/80" : "text-slate-500 hover:text-slate-800"}`}
            >
              <span>{t('revenue_audit', '收款确权')}</span>
              <span
                className={`px-2 py-0.5 rounded-full text-xs font-bold ${activeTab === "pending" ? "bg-blue-600 text-white" : "bg-slate-200 text-slate-600"}`}
              >
                {auditTasks.length}
              </span>
            </button>
            <button
              onClick={() => setActiveTab("linked")}
              title={`查看自动${t('linked_audit', '联动确权')}记录`}
              className={`px-4 md:px-5 py-2.5 rounded-xl text-xs md:text-sm font-bold transition-all flex items-center space-x-2 ${activeTab === "linked" ? "bg-white text-slate-900 shadow-sm border border-slate-200/80" : "text-slate-500 hover:text-slate-800"}`}
            >
              <span>{t('linked_audit', '联动确权')}</span>
              <span
                className={`px-2 py-0.5 rounded-full text-xs font-bold ${activeTab === "linked" ? "bg-emerald-600 text-white" : "bg-slate-200 text-slate-600"}`}
              >
                {linkedTasks.length}
              </span>
            </button>
            <button
              onClick={() => setActiveTab("consumption")}
              title={`查看待处理${t('consumption_audit', '消耗确权')}任务`}
              className={`px-4 md:px-5 py-2.5 rounded-xl text-xs md:text-sm font-bold transition-all flex items-center space-x-2 ${activeTab === "consumption" ? "bg-white text-slate-900 shadow-sm border border-slate-200/80" : "text-slate-500 hover:text-slate-800"}`}
            >
              <span>{t('consumption_audit', '消耗确权')}</span>
              <span
                className={`px-2 py-0.5 rounded-full text-xs font-bold ${activeTab === "consumption" ? "bg-rose-600 text-white" : "bg-slate-200 text-slate-600"}`}
              >
                {consumptionTasks.length}
              </span>
            </button>
            <button
              onClick={() => setActiveTab("confirmed")}
              title={`查看已完成${t('status_confirmed', '确权')}的记录`}
              className={`px-4 md:px-5 py-2.5 rounded-xl text-xs md:text-sm font-bold transition-all flex items-center space-x-2 ${activeTab === "confirmed" ? "bg-white text-slate-900 shadow-sm border border-slate-200/80" : "text-slate-500 hover:text-slate-800"}`}
            >
              <span>{t('audit_records', '确权记录')}</span>
              <span
                className={`px-2 py-0.5 rounded-full text-xs font-bold ${activeTab === "confirmed" ? "bg-blue-600 text-white" : "bg-slate-200 text-slate-600"}`}
              >
                {confirmedTasks.length}
              </span>
            </button>
            <button
              onClick={() => setActiveTab("history")}
              title="成本审计记录回溯"
              className={`px-4 md:px-5 py-2.5 rounded-xl text-xs md:text-sm font-bold transition-all flex items-center space-x-2 ${activeTab === "history" ? "bg-white text-slate-900 shadow-sm border border-slate-200/80" : "text-slate-500 hover:text-slate-800"}`}
            >
              <span>成本审计记录</span>
            </button>
            <CostPrivacyToggle size="sm" />
          </div>
        </div>

        <Card
          title={
            activeTab === "pending"
              ? `待处理${t('revenue_audit', '收款确权')} (${auditTasks.length})`
              : activeTab === "consumption"
                ? `待处理${t('consumption_audit', '消耗确权')} (${consumptionTasks.length})`
                : activeTab === "linked"
                  ? `${t('linked_audit', '联动确权')}记录`
                  : activeTab === "confirmed"
                    ? `${t('audit_records', '确权记录')} (${confirmedTasks.length})`
                    : "成本审计记录"
          }
          noPadding
          className={`${UI_TOKENS.RADIUS_PANEL} overflow-hidden`}
          headerAction={
            <div className="flex flex-wrap items-center justify-end gap-3">
              <BusinessDateFilter
                month={startDate || endDate ? '' : selectedMonth}
                onMonthChange={(m) => {
                  setSelectedMonth(m);
                  setStartDate('');
                  setEndDate('');
                }}
                startDate={startDate}
                endDate={endDate}
                onDateRangeChange={(s, e) => {
                  setStartDate(s);
                  setEndDate(e);
                  setSelectedMonth('');
                }}
                onClear={() => {
                  setSelectedMonth(getLocalMonthString());
                  setStartDate('');
                  setEndDate('');
                }}
              />

              {activeTab === "consumption" && (
                <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-xl border border-slate-200 gap-0.5">
                  {([
                    { key: "all", label: "全部" },
                    { key: "pending", label: "待确权" },
                    { key: "confirmed", label: "已确权" },
                  ] as const).map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setConsumptionStatusFilter(item.key)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                        consumptionStatusFilter === item.key
                          ? "bg-white text-slate-900 shadow-xs"
                          : "text-slate-500 hover:text-slate-800"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}

              <button
                onClick={handleRefresh}
                disabled={isRefreshing}
                className={`px-3 py-1.5 bg-slate-50 text-slate-600 border border-slate-200 rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-slate-100 transition-all flex items-center ${isRefreshing ? "opacity-50 cursor-not-allowed" : ""}`}
              >
                <svg
                  className={`w-3 h-3 mr-1.5 ${isRefreshing ? "animate-spin" : ""}`}
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                  />
                </svg>
                {isRefreshing ? "刷新中..." : "刷新"}
              </button>
              {(activeTab === "pending" || activeTab === "consumption") && (
                <button
                  type="button"
                  onClick={handleBatchConfirm}
                  className="px-3 py-1.5 bg-slate-100 text-slate-600 border border-slate-200 rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-slate-200 transition-all flex items-center space-x-1.5 cursor-pointer"
                  title="消耗须逐笔试算；收款可单笔直接确权"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  <span>批量确权（请逐笔操作）</span>
                </button>
              )}
              {activeTab !== "history" && (
                <button
                  onClick={handleCheckInventory}
                  className="px-3 py-1.5 bg-blue-50 text-blue-600 border border-blue-200 rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-blue-100 transition-all flex items-center"
                >
                  <svg
                    className="w-3 h-3 mr-1.5"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                    xmlns="http://www.w3.org/2000/svg"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4"
                    />
                  </svg>
                  入库检查
                </button>
              )}
              <button
                onClick={exportToExcel}
                disabled={!canExport}
                title={getExportButtonTitle(canExport, '导出 Excel')}
                className={`px-3 py-1.5 border rounded-xl text-[10px] font-black uppercase tracking-widest transition-all flex items-center ${
                  !canExport
                    ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed opacity-60'
                    : 'bg-emerald-50 text-emerald-600 border-emerald-200 hover:bg-emerald-100 cursor-pointer'
                }`}
              >
                <svg
                  className="w-3 h-3 mr-1.5"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
                  />
                </svg>
                导出
              </button>
              {activeTab === 'consumption' && (isNpcxie || isAdmin || user.id === 'npcxie' || user.category === '系统管理员' || user.role === Role.Admin) && (
                <button
                  onClick={() => setIsStatementModalOpen(true)}
                  className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-[10px] font-black uppercase tracking-widest shadow-sm transition-all flex items-center space-x-1.5 active:scale-95 cursor-pointer"
                  title="上传付款流水 Excel (.xls/.xlsx) 进行自动化校验与冲突匹配"
                >
                  <span>🏦 导入流水校验</span>
                </button>
              )}
            </div>
          }
        >
          <div
            className="relative max-h-[calc(100vh-14rem)] overflow-auto"
          >
            {isRefreshing && (
              <div className="absolute inset-0 z-30 bg-white/70 backdrop-blur-[2px] flex items-center justify-center transition-all">
                <div className="flex items-center space-x-3 bg-slate-900 text-white px-5 py-2.5 rounded-2xl shadow-md text-xs font-bold">
                  <svg className="w-4 h-4 animate-spin text-blue-400" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                  <span>正在同步最新确权数据...</span>
                </div>
              </div>
            )}
            {(activeTab === "history" || activeTab === "consumption") ? (
              <table className="w-full text-left min-w-[1280px] border-collapse">
                <thead className="sticky top-0 z-20 bg-slate-100 text-xs font-bold text-slate-700 uppercase tracking-wider border-b border-slate-200 whitespace-nowrap shadow-sm">
                  <tr>
                    {activeTab === "consumption" && (
                      <th className="w-10 px-3 py-2 text-center whitespace-nowrap sticky top-0 left-0 z-40 bg-slate-100">
                        <input
                          type="checkbox"
                          checked={isAllSelected}
                          onChange={toggleSelectAll}
                          className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                          title={isAllSelected ? "取消全选" : "全选当前页"}
                        />
                      </th>
                    )}
                    <th className={`px-4 py-2 whitespace-nowrap min-w-[96px] sticky top-0 z-40 bg-slate-100 border-r border-slate-200/80 shadow-[2px_0_5px_-2px_rgba(0,0,0,0.1)] ${activeTab === "consumption" ? "left-10" : "left-0"}`}>申报编号</th>
                    <th className="px-4 py-2 whitespace-nowrap min-w-[88px]">业务日期</th>
                    <th className="px-4 py-2 whitespace-nowrap min-w-[88px]">提报日期</th>
                    <th className="px-4 py-2 whitespace-nowrap min-w-[72px]">提炼类型</th>
                    <th className="px-4 py-2 text-center whitespace-nowrap min-w-[88px]">{TERMINOLOGY.BUSINESS_UNIT}</th>
                    <th className="px-4 py-2 font-bold whitespace-nowrap min-w-[100px]">{TERMINOLOGY.LOG_OPERATOR_ID}</th>
                    <th className="px-4 py-2 font-bold whitespace-nowrap min-w-[88px]">项目类型</th>
                    <th className="px-3 py-2 text-right whitespace-nowrap min-w-[72px]">非效对冲</th>
                    <th className="px-3 py-2 text-right whitespace-nowrap min-w-[44px]">A</th>
                    <th className="px-3 py-2 text-right whitespace-nowrap min-w-[64px]">C积分</th>
                    <th className="px-4 py-2 text-right font-bold whitespace-nowrap min-w-[60px]">{t('c_weight', 'C权')}</th>
                    <th className="px-4 py-2 text-right font-bold whitespace-nowrap min-w-[96px]">{t('revenue_initial', '款初')}/{t('revenue_hedged', '款当')}</th>
                    <th className="px-3 py-2 text-right whitespace-nowrap min-w-[44px]">B1</th>
                    <th className="px-3 py-2 text-right whitespace-nowrap min-w-[64px]">B2积分</th>
                    <th className="px-4 py-2 text-right font-bold whitespace-nowrap min-w-[60px]">{t('b2_weight', 'B2权')}</th>
                    <th className="px-4 py-2 text-right font-bold whitespace-nowrap min-w-[96px]">{t('value_initial', '产初')}/{t('value_hedged', '产当')}</th>
                    <th className="px-4 py-2 text-center whitespace-nowrap min-w-[88px]">{t('status_confirmed', '确权')}日期</th>
                    <th className="px-4 py-2 text-right whitespace-nowrap min-w-[80px]">{t('status_confirmed', '确权')}状态</th>
                    {(activeTab === "consumption" || (activeTab === "history" && canRevokeConsume)) && (
                      <th className="sticky top-0 right-0 z-40 bg-slate-100 border-l border-slate-200/80 shadow-[-2px_0_5px_-2px_rgba(0,0,0,0.08)] px-4 py-2 text-right whitespace-nowrap min-w-[100px]">
                        <div className="flex items-center justify-end space-x-2">
                          <span>操作控制</span>
                          {activeTab === "consumption" && (
                            <button
                              type="button"
                              onClick={handleBatchConfirm}
                              title="消耗须逐笔试算；收款可单笔直接确权"
                              className="inline-flex items-center space-x-1 px-2.5 py-1 bg-slate-200 hover:bg-slate-300 text-slate-600 text-xs font-bold rounded-lg transition-all cursor-pointer"
                            >
                              <CheckCheck className="w-3.5 h-3.5" />
                              <span>批量确权</span>
                            </button>
                          )}
                        </div>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {(activeTab === "history" ? paginatedHistoryTasks : paginatedConsumptionTasks).map((log) => {
                    if (!log) return null;
                    const { cWeightNum, cWeightValue, b2WeightValue, revLimitStr, valLimitB2Str } = formatMineralMirrorFields(log, resources, mineralStatusMap);
                    
                    const collectorUser = users.find((u) => u.id === log.recordedCollectorId);
                    const collectorDisplay = collectorUser
                      ? `${collectorUser.name} | ${collectorUser.category || ""}`
                      : formatCollectorDisplay(log.recordedCollectorId, users);
                    const isTouched = lastTouchedLogIds.has(log.id);

                    return (
                      <tr
                        key={log.id}
                        id={`audit-row-${log.id}`}
                        className={`transition-all duration-300 ${isTouched ? "bg-amber-100/90 ring-2 ring-amber-400 border-l-4 border-amber-500 shadow-md" : "hover:bg-rose-50/30"} group`}
                      >
                        {activeTab === "consumption" && (
                          <td className={`w-10 px-3 py-2 text-center sticky left-0 z-30 ${isTouched ? "bg-amber-100" : "bg-white group-hover:bg-rose-50"}`}>
                            <input
                              type="checkbox"
                              checked={selectedLogIds.has(log.id)}
                              disabled={log.status !== AuditStatus.Pending}
                              onChange={() => toggleSelectLog(log.id)}
                              className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                            />
                          </td>
                        )}
                        <td className={`px-4 py-2 sticky z-30 border-r border-slate-200/80 shadow-[2px_0_5px_-2px_rgba(0,0,0,0.08)] ${activeTab === "consumption" ? "left-10" : "left-0"} ${isTouched ? "bg-amber-100" : "bg-white group-hover:bg-rose-50"}`}>
                          {(() => {
                            const safeLogId = String(log.id ?? '');
                            return (
                              <span className="font-mono text-xs font-bold text-slate-900 group-hover:text-rose-600">
                                {safeLogId.includes('#') ? safeLogId.substring(safeLogId.lastIndexOf('#')) : '#' + safeLogId}
                              </span>
                            );
                          })()}
                        </td>
                        <td className="px-4 py-2 text-xs font-mono font-semibold text-slate-600">{resolveLogBusinessDate(log).split(' ')[0]}</td>
                        <td className="px-4 py-2 text-xs font-mono text-slate-500">{formatSubmissionDate(log.timestamp)}</td>
                        <td className="px-4 py-2 text-xs font-bold text-slate-600">{log.type}</td>
                        <td className="px-4 py-2 text-center">
                            <span className="text-xs font-bold text-slate-900 block">
                              {users.find((u) => u.id === log.rankId)?.center || "未分配"}
                            </span>
                        </td>
                        <td className="px-4 py-2 font-bold text-slate-900 text-xs">{collectorDisplay}</td>
                        <td className="px-4 py-2 text-xs font-semibold text-slate-600">{log.type}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-indigo-600 text-xs">
                          {(log.type === RefineType.NonEffectiveHours || isNonEffectiveHoursEffective(log)) ? maskMoney(Math.round(getNonEffectiveHoursDeduction(log))) : '-'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-blue-600 text-xs">
                          {(isDynamicCostLog(log) && log.costCategory === 'A') ? maskMoney(Math.round(log.dynamicCost)) : '-'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-amber-600 text-xs">
                          {(isDynamicCostLog(log) && log.costCategory === 'C') ? maskMoney(Math.round(log.dynamicCost)) : '-'}
                        </td>
                        <td className={`px-4 py-2 text-right font-mono font-bold text-xs ${cWeightNum !== undefined && cWeightNum < 0.8 ? 'bg-amber-100/70 text-amber-900' : 'text-amber-700 bg-amber-50/20'}`} title={cWeightNum !== undefined && cWeightNum < 0.8 ? "当前 C 权低于 0.8，请确认风险。" : undefined}>
                          <span className="inline-flex items-center justify-end gap-1">
                            {cWeightValue}
                            {cWeightNum !== undefined && cWeightNum < 0.8 && (
                              <span className="px-1 py-0.2 text-[10px] bg-amber-500 text-white rounded font-bold shadow-sm" title="当前 C 权低于 0.8，请确认风险。">
                                ⚠️ 低
                              </span>
                            )}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-right font-mono font-semibold text-amber-800 bg-amber-50/10 text-xs">
                          {revLimitStr}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-rose-600 text-xs">
                          {(isDynamicCostLog(log) && log.costCategory === 'B' && log.valueConsumptionMode === 'B1') ? maskMoney(Math.round(log.dynamicCost)) : '-'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-emerald-600 text-xs">
                          {(isDynamicCostLog(log) && log.costCategory === 'B' && log.valueConsumptionMode === 'B2') ? maskMoney(Math.round(log.dynamicCost)) : '-'}
                        </td>
                        <td className="px-4 py-2 text-right font-mono font-bold text-emerald-700 bg-emerald-50/20 text-xs">
                          {b2WeightValue}
                        </td>
                        <td className="px-4 py-2 text-right font-mono font-semibold text-emerald-800 bg-emerald-50/10 text-xs">
                          {valLimitB2Str}
                        </td>
                        <td className="px-6 py-2 text-center">
                          <span className="text-xs font-mono font-semibold text-slate-500 whitespace-nowrap">
                            {formatConfirmedAtCell(log.confirmedAt)}
                          </span>
                        </td>
                        <td className="px-6 py-2 text-right">
                          <span className={`px-3 py-1 rounded-full text-xs font-bold ${
                            log.status === AuditStatus.Approved ? 'bg-emerald-100 text-emerald-700' :
                            log.status === AuditStatus.Confirmed ? 'bg-amber-100 text-amber-700' :
                            log.status === AuditStatus.Rejected ? 'bg-rose-100 text-rose-700' : 'bg-blue-100 text-blue-700'
                          }`}>
                            {formatAuditStatusLabel(log.status)}
                          </span>
                        </td>
                        {(activeTab === "consumption" || (activeTab === "history" && canRevokeConsume)) && (
                          <td className={`sticky right-0 z-30 border-l border-slate-200/80 shadow-[-2px_0_5px_-2px_rgba(0,0,0,0.08)] px-4 py-2 text-right ${isTouched ? "bg-amber-100" : "bg-white group-hover:bg-rose-50"}`}>
                            {log.status === AuditStatus.Pending && activeTab === "consumption" ? (
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleAction(log, "reject")}
                                  disabled={processingLogIds.has(log.id) || !(log.miningId === 'SYSTEM_DEDUCTION' || log.costCategory === 'D' || log.type === RefineType.NonEffectiveHours || isProjectWritable(resources.find(r => r.id === log.miningId)))}
                                  className="px-3 py-1.5 border border-rose-200 text-rose-600 text-xs font-bold rounded-lg hover:bg-rose-500 hover:text-white transition-all disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
                                >
                                  驳回
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmingLog(log)}
                                  disabled={processingLogIds.has(log.id) || !(log.miningId === 'SYSTEM_DEDUCTION' || log.costCategory === 'D' || log.type === RefineType.NonEffectiveHours || isProjectWritable(resources.find(r => r.id === log.miningId)))}
                                  className="px-3 py-1.5 bg-slate-900 text-white text-xs font-bold rounded-lg hover:bg-blue-600 shadow-sm active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
                                >
                                  确权审核
                                </button>
                              </div>
                            ) : canRevokeConsume && isRevocableConsumeLog(log) ? (
                              <div className="flex items-center justify-end">
                                <button
                                  type="button"
                                  onClick={() => {
                                    revokeAttemptNonceRef.current = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
                                    setRevokingLog(log);
                                  }}
                                  disabled={isRevokingConsume || processingLogIds.has(log.id)}
                                  title="撤销已确权状态，退回待确权并由服务端同步冲销相关成本包与项目权重"
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-rose-300 bg-rose-50 text-rose-600 text-xs font-bold rounded-lg hover:bg-rose-600 hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
                                >
                                  <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                                  <span>撤销确权</span>
                                </button>
                              </div>
                            ) : (
                              <span className="text-slate-400 text-xs">—</span>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                  {(activeTab === "history" ? historyTasks.length : consumptionDisplayTasks.length) === 0 && (
                    <tr>
                      <td colSpan={activeTab === "consumption" ? 20 : canRevokeConsume ? 19 : 18} className="px-6 py-16 text-center">
                        <div className="max-w-md mx-auto bg-slate-50/90 rounded-xl p-4 border border-dashed border-slate-200 shadow-sm">
                          <div className="w-10 h-10 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center mx-auto mb-3 font-bold text-base">
                            ✓
                          </div>
                          <h4 className="text-sm font-bold text-slate-800 mb-1">
                            {activeTab === "consumption" ? "当前筛选下暂无待确权的【消耗单据】" : "当前筛选下暂无动态消耗审计记录"}
                          </h4>
                          <p className="text-xs text-slate-500 mb-4 leading-relaxed">
                            {activeTab === "consumption"
                              ? "动态消耗需在「动态消耗」模块由经管员/提报员申请，提交后将在此列表进行审核与对冲确权。"
                              : "可以在右上角切换月份或自定义起止日期，检索往期动态消耗对冲及分流历史记录。"}
                          </p>
                          <div className="flex flex-wrap items-center justify-center gap-2">
                            {(startDate || endDate || selectedMonth !== getLocalMonthString()) && (
                              <button
                                onClick={() => {
                                  setSelectedMonth(getLocalMonthString());
                                  setStartDate('');
                                  setEndDate('');
                                }}
                                className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-xl hover:bg-slate-100 transition-all shadow-sm"
                              >
                                重置为当月
                              </button>
                            )}
                            {activeTab === "consumption" && (
                              <button
                                onClick={() => {
                                  const btn = document.querySelector('button[title*="动态消耗"]') as HTMLElement;
                                  if (btn) btn.click();
                                }}
                                className="px-3 py-1.5 bg-rose-600 text-white text-xs font-bold rounded-xl hover:bg-rose-700 transition-all shadow-sm"
                              >
                                去动态消耗提报
                              </button>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-left min-w-[880px] border-collapse">
                <thead className="sticky top-0 z-20 bg-slate-100 text-xs font-bold text-slate-700 uppercase tracking-wider border-b border-slate-200 whitespace-nowrap shadow-sm">
                  <tr>
                    {activeTab === "pending" && (
                      <th className="w-10 px-3 py-2 text-center whitespace-nowrap sticky top-0 left-0 z-40 bg-slate-100">
                        <input
                          type="checkbox"
                          checked={isAllSelected}
                          onChange={toggleSelectAll}
                          className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                          title={isAllSelected ? "取消全选" : "全选当前页"}
                        />
                      </th>
                    )}
                    <th className={`px-4 py-2 whitespace-nowrap min-w-[88px] sticky top-0 z-40 bg-slate-100 border-r border-slate-200/80 shadow-[2px_0_5px_-2px_rgba(0,0,0,0.1)] ${activeTab === "pending" ? "left-10" : "left-0"}`}>申报编号</th>
                    <th className="px-4 py-2 whitespace-nowrap min-w-[88px]">业务日期</th>
                    <th className="px-3 md:px-4 py-2 whitespace-nowrap min-w-[80px]">{TERMINOLOGY.BUSINESS_UNIT}</th>
                    <th className="px-3 md:px-4 py-2 whitespace-nowrap min-w-[80px]">{t('mining_code', '项目编号')}</th>
                    <th className="hidden md:table-cell px-4 py-2 whitespace-nowrap min-w-[88px]">{t('collector', '采集主体')}</th>
                    <th className="px-3 md:px-4 py-2 text-right whitespace-nowrap min-w-[84px]">
                      {activeTab === "linked" ? `输入${t('production_value', '产值')}` : (activeTab === "pending" ? `输入${t('revenue', '收款')}` : "输入数值")}
                    </th>
                    <th className="px-3 md:px-4 py-2 text-right whitespace-nowrap min-w-[76px]">注入积分</th>
                    {(activeTab === "linked" ||
                      activeTab === "confirmed") && (
                      <>
                        <th className="hidden xl:table-cell px-4 py-2 text-center whitespace-nowrap min-w-[76px]">
                          {t('status_confirmed', '确权')}时间
                        </th>
                        <th className="hidden xl:table-cell px-4 py-2 text-center whitespace-nowrap min-w-[76px]">
                          预计{t('status_approved', '入库')}
                        </th>
                      </>
                    )}
                    <th className="px-3 md:px-4 py-2 text-right whitespace-nowrap min-w-[84px]">
                      {activeTab === "pending" ? "收款包" : (activeTab === "linked" ? "产兑包" : "收款包/产兑包")}
                    </th>
                    <th className="sticky top-0 right-0 z-40 bg-slate-100 border-l border-slate-200/80 shadow-[-2px_0_5px_-2px_rgba(0,0,0,0.08)] px-3 md:px-6 py-2 text-right whitespace-nowrap min-w-[100px]">
                      <div className="flex items-center justify-end space-x-2">
                        <span>操作控制</span>
                        {activeTab === "pending" && (
                          <button
                            type="button"
                            onClick={handleBatchConfirm}
                            title="消耗须逐笔试算；收款可单笔直接确权"
                            className="inline-flex items-center space-x-1 px-2.5 py-1 bg-slate-200 hover:bg-slate-300 text-slate-600 text-xs font-bold rounded-lg transition-all cursor-pointer"
                          >
                            <CheckCheck className="w-3.5 h-3.5" />
                            <span>批量确权</span>
                          </button>
                        )}
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {(() => {
                    switch (activeTab) {
                      case "pending":
                        return paginatedAuditTasks;
                      case "linked":
                        return paginatedLinkedTasks;
                      case "confirmed":
                        return paginatedConfirmedTasks;
                      default:
                        return paginatedHistoryTasks;
                    }
                  })().map((log) => {
                    if (!log) return null;
                    const isConsumption = isDynamicCostLog(log);
                    const isDeduction = log.type === RefineType.NonEffectiveHours;

                    const confirmedDate = log.confirmedAt
                      ? new Date(log.confirmedAt)
                      : null;
                    const estimatedEntryDate = confirmedDate
                      ? new Date(confirmedDate)
                      : null;
                    if (estimatedEntryDate)
                      estimatedEntryDate.setMonth(
                        estimatedEntryDate.getMonth() + 3,
                      );

                    const isTouched = lastTouchedLogIds.has(log.id);

                    const cellBgClass = isTouched
                      ? "bg-amber-100"
                      : isDeduction
                        ? "bg-rose-100 group-hover:bg-rose-200/60"
                        : isConsumption
                          ? "bg-rose-50 group-hover:bg-rose-100/60"
                          : "bg-white group-hover:bg-slate-100";

                    return (
                      <tr
                        key={log.id}
                        id={`audit-row-${log.id}`}
                        className={`transition-all duration-300 ${isTouched ? "bg-amber-100/90 ring-2 ring-amber-400 border-l-4 border-amber-500 shadow-md" : "hover:bg-slate-50/80"} group ${isConsumption ? "bg-rose-50/20" : ""} ${isDeduction ? "bg-rose-100/30" : ""}`}
                      >
                        {activeTab === "pending" && (
                          <td className={`w-10 px-3 py-2 text-center sticky left-0 z-30 ${cellBgClass}`}>
                            <input
                              type="checkbox"
                              checked={selectedLogIds.has(log.id)}
                              onChange={() => toggleSelectLog(log.id)}
                              className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                            />
                          </td>
                        )}
                        <td className={`px-4 py-2 sticky z-30 border-r border-slate-200/80 shadow-[2px_0_5px_-2px_rgba(0,0,0,0.08)] ${activeTab === "pending" ? "left-10" : "left-0"} ${cellBgClass}`}>
                          <span className="font-mono text-xs font-bold text-slate-900 group-hover:text-blue-500 block">
                            #{log.id}
                          </span>
                        </td>
                        <td className="px-4 py-2">
                          <span className="text-xs font-mono font-semibold text-slate-600 whitespace-nowrap block">
                            {resolveLogBusinessDate(log).split(' ')[0]}
                          </span>
                        </td>
                        <td className="px-3 md:px-4 py-2">
                          <span className="text-xs font-bold text-slate-900 block">
                            {users.find((u) => u.id === log.rankId)?.center || "未分配"}
                          </span>
                        </td>
                        <td className="px-3 md:px-4 py-2">
                          <span className="text-xs font-bold text-slate-500 uppercase">
                            {log.miningId}
                          </span>
                        </td>
                        <td className="hidden md:table-cell px-4 py-2">
                          <span className="text-xs font-semibold text-slate-700">
                            {formatCollectorDisplay(log.recordedCollectorId, users)}
                          </span>
                        </td>
                        <td className="px-3 md:px-4 py-2 text-right">
                          <span className="font-mono font-semibold text-xs text-slate-700 block">
                            {formatMoney(getRawInputAmount(log))}
                          </span>
                        </td>
                        <td className="px-3 md:px-4 py-2 text-right">
                          <span
                            className={`font-mono font-bold text-xs ${isConsumption ? "text-slate-400 line-through" : "text-slate-900"}`}
                          >
                            {formatMoney(calculateInjectedAmount(log))}
                          </span>
                        </td>
                        {(activeTab === "linked" ||
                          activeTab === "confirmed") && (
                          <>
                            <td className="hidden xl:table-cell px-4 py-2 text-center">
                              <span className="text-xs font-mono text-slate-500">
                                {confirmedDate?.toLocaleDateString() || "-"}
                              </span>
                            </td>
                            <td className="hidden xl:table-cell px-4 py-2 text-center">
                              <span className="text-xs font-mono text-blue-600 font-bold">
                                {estimatedEntryDate?.toLocaleDateString() ||
                                  "-"}
                              </span>
                            </td>
                          </>
                        )}
                        <td className="px-3 md:px-4 py-2 text-right">
                          <span
                            className={`font-mono font-bold text-xs ${log.netValue < 0 ? "text-rose-500" : "text-blue-600"}`}
                          >
                            {log.netValue > 0 ? "+" : ""}
                            {formatMoney(log.netValue)}
                          </span>
                        </td>
                        <td className={`sticky right-0 z-30 border-l border-slate-200/80 shadow-[-2px_0_5px_-2px_rgba(0,0,0,0.08)] px-3 md:px-6 py-2 text-right ${cellBgClass}`}>
                          {activeTab === "pending" || (activeTab === "linked" && log.status === AuditStatus.Pending) ? (
                            <div className="flex items-center justify-end space-x-2">
                              {activeTab === "linked" ||
                              (log.category === RefineCategory.Value &&
                              (log.confirmationType === "联动确权" || (log.confirmationType as any) === "自动确权")) ? (
                                <div className="flex flex-col items-end">
                                  <span className="text-xs font-bold text-amber-600 uppercase tracking-tight mb-1">
                                    等待服务端收款联动
                                  </span>
                                  <div className="flex space-x-2">
                                    <button
                                      onClick={() =>
                                        handleAction(log, "reject")
                                      }
                                      disabled={processingLogIds.has(log.id) || !(log.miningId === 'SYSTEM_DEDUCTION' || log.costCategory === 'D' || log.type === RefineType.NonEffectiveHours || isProjectWritable(resources.find(r => r.id === log.miningId)))}
                                      title="驳回该笔申请"
                                      className="px-3 py-1.5 border border-rose-200 text-rose-600 text-xs font-bold rounded-lg hover:bg-rose-500 hover:text-white transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                      驳回
                                    </button>
                                    <button
                                      disabled
                                      className="px-3 py-1.5 bg-slate-100 text-slate-400 text-xs font-bold rounded-lg cursor-not-allowed"
                                      title="联动确权由服务端按全项目 F.1 口径自动执行，前端只读展示"
                                    >
                                      联动在途
                                    </button>
                                  </div>
                                </div>
                                ) : (
                                  <div className="flex flex-col items-end gap-1.5 w-24">
                                    {canRevokeConsume && isDynamicCostLog(log) ? (
                                      <button
                                        onClick={() => setConfirmingLog(log)}
                                        disabled={processingLogIds.has(log.id) || !(log.miningId === 'SYSTEM_DEDUCTION' || log.costCategory === 'D' || log.type === RefineType.NonEffectiveHours || isProjectWritable(resources.find(r => r.id === log.miningId)))}
                                        className="w-full px-2 py-1.5 bg-rose-600 text-white text-xs font-bold rounded-lg hover:bg-rose-700 shadow-md active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                                      >
                                        消耗确权
                                      </button>
                                    ) : (
                                      <button
                                        onClick={() => handleAction(log, "approve")}
                                        disabled={processingLogIds.has(log.id) || !(log.miningId === 'SYSTEM_DEDUCTION' || log.costCategory === 'D' || log.type === RefineType.NonEffectiveHours || isProjectWritable(resources.find(r => r.id === log.miningId)))}
                                        title={
                                          isDynamicCostLog(log)
                                            ? "消耗确权"
                                            : "收款确权，待确权资产将转为已确权"
                                        }
                                        className="w-full px-2 py-1.5 bg-slate-900 text-white text-xs font-bold rounded-lg hover:bg-blue-600 shadow-md active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                                      >
                                        {isDynamicCostLog(log) ? "消耗确权" : "收款确权"}
                                      </button>
                                    )}
                                    <button
                                      onClick={() => handleAction(log, "reject")}
                                      disabled={processingLogIds.has(log.id) || !(log.miningId === 'SYSTEM_DEDUCTION' || log.costCategory === 'D' || log.type === RefineType.NonEffectiveHours || isProjectWritable(resources.find(r => r.id === log.miningId)))}
                                      title="驳回该笔申请，记录将标记为已驳回"
                                      className="w-full px-2 py-1.5 border border-rose-200 text-rose-600 text-xs font-bold rounded-lg hover:bg-rose-500 hover:text-white transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                      驳回
                                    </button>
                                  </div>
                                )}
                            </div>
                          ) : (
                            <div className="flex flex-col items-end">
                              <Badge
                                variant={
                                  log.status === AuditStatus.Approved
                                    ? "success"
                                    : log.status === AuditStatus.Confirmed
                                      ? "warning"
                                      : "error"
                                }
                              >
                                {log.status === AuditStatus.Approved ? '入库' : log.status}
                              </Badge>
                              {log.status === AuditStatus.Confirmed && (
                                <span className="text-[10px] font-bold text-slate-400 uppercase mt-1 tracking-tight">
                                  {formatConfirmationType(log)}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {(activeTab === "pending" ? auditTasks.length : activeTab === "linked" ? linkedTasks.length : confirmedTasks.length) === 0 && (
                    <tr>
                      <td colSpan={activeTab === "pending" ? 10 : 11} className="px-6 py-16 text-center">
                        <div className="max-w-md mx-auto bg-slate-50/90 rounded-xl p-4 border border-dashed border-slate-200 shadow-sm">
                          <div className="w-10 h-10 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center mx-auto mb-3 font-bold text-base">
                            ✓
                          </div>
                          <h4 className="text-sm font-bold text-slate-800 mb-1">
                            {activeTab === "pending" && "当前筛选下暂无待处理的【收款确权】任务"}
                            {activeTab === "linked" && "当前筛选下暂无【产值联动】确权明细"}
                            {activeTab === "confirmed" && "当前筛选下暂无已确权的历史记录"}
                          </h4>
                          <p className="text-xs text-slate-500 mb-4 leading-relaxed">
                            {activeTab === "pending" && "如刚提交了核算申请，可调整月份筛选，或点击上方筛选栏的「刷新」同步最新数据。"}
                            {activeTab === "linked" && "产值端单据将在对应的收款确权完成时由系统自动触发联动确权。"}
                            {activeTab === "confirmed" && "可切换筛选月份或自定义起止日期，检索往期已确权记录。"}
                          </p>
                          <div className="flex flex-wrap items-center justify-center gap-2">
                            {(startDate || endDate || selectedMonth !== getLocalMonthString()) && (
                              <button
                                onClick={() => {
                                  setSelectedMonth(getLocalMonthString());
                                  setStartDate('');
                                  setEndDate('');
                                }}
                                className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-xl hover:bg-slate-100 transition-all shadow-sm"
                              >
                                重置为当月
                              </button>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>

          {/* Pagination Controls */}
          {(() => {
            const currentTasksLength = activeTab === "history" ? historyTasks.length : 
                                     activeTab === "consumption" ? consumptionDisplayTasks.length :
                                     activeTab === "confirmed" ? confirmedTasks.length :
                                     activeTab === "pending" ? auditTasks.length :
                                     activeTab === "linked" ? linkedTasks.length : 0;
            if (currentTasksLength <= PAGE_SIZE) return null;
            return (
              <div className="flex items-center justify-between px-6 py-4 bg-white border-t border-slate-100">
                <div className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                  显示 {Math.min(currentTasksLength, (currentPage - 1) * PAGE_SIZE + 1)}-{Math.min(currentTasksLength, currentPage * PAGE_SIZE)} / 共 {currentTasksLength} 条
                </div>
                <div className="flex items-center gap-4">
                  <div className="flex items-center gap-1">
                    <button 
                      disabled={currentPage === 1}
                      onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                      className="p-2 rounded-lg hover:bg-slate-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                    >
                      <ChevronLeft size={18} className="text-slate-600" />
                    </button>
                    <div className="flex items-center gap-1.5 px-3 py-1 bg-slate-50 rounded-lg border border-slate-200">
                      <span className="text-xs font-black text-slate-900">{currentPage}</span>
                      <span className="text-[10px] font-bold text-slate-400">/</span>
                      <span className="text-[10px] font-bold text-slate-400">{Math.ceil(currentTasksLength / PAGE_SIZE)}</span>
                    </div>
                    <button 
                      disabled={currentPage === Math.ceil(currentTasksLength / PAGE_SIZE)}
                      onClick={() => setCurrentPage(prev => Math.min(Math.ceil(currentTasksLength / PAGE_SIZE), prev + 1))}
                      className="p-2 rounded-lg hover:bg-slate-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                    >
                      <ChevronRight size={18} className="text-slate-600" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}
        </Card>
        <StatementVerificationModal
          isOpen={isStatementModalOpen}
          onClose={() => setIsStatementModalOpen(false)}
          onSuccessRefresh={handleRefresh}
        />
      </div>
    );
  };

  export default Auditing;

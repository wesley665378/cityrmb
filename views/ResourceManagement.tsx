
import React, { useState, useEffect, useMemo } from 'react';
import { Loader2, RefreshCw, AlertCircle, CheckCircle2, Download } from 'lucide-react';
import { User, MiningResource, RefineType, Role, ProjectStatus, ValueCreationLog, InternalTransaction, RefineCategory, SystemConfig } from '../types';
import { isSystemAdmin, canExportExcel, getExportButtonTitle, EXPORT_DISABLED_TOOLTIP } from '../src/utils/accessControl';
import { BusinessDateFilter } from '../src/components/BusinessDateFilter';
import { getLocalMonthString } from '../src/utils/dateUtils';
import { Card, ProgressBar, Badge, ProjectStatusBadge } from '../src/components/UI';
import { XLSX, exportWorkbook, buildExcelFilename, EXCEL_IMPORT_MAX_BYTES, EXCEL_IMPORT_MAX_ROWS } from '../src/utils/excelIo';
import { deriveProjectStatus } from '../src/utils/projectStatus';
import { aggregateMiningQuadrantsFromLogs } from '../src/utils/purification';
import { getInitialRevenueCapacity, getInitialValueCapacity, mineInitialNetAmount } from '../src/utils/miningCapacity';
import { roundMoney, formatMoney } from '../src/utils/formatMoney';
import { toast } from 'sonner';
import { deleteMiningResource, toastApiError } from '../src/api';
import { CityGuardianModal, useCityGuardianModal } from '../src/components/CityGuardianModal';
import StandardModal from '../src/components/StandardModal';
import { MiningResourceQueryView, normalizeMiningId } from '../src/components/MiningResourceQueryView';
import { useTerms } from '../src/hooks/useTerms';

interface FailedImportRow {
  lineNum: number;
  miningId: string;
  raw: any;
  reason: string;
}
import { formatProjectStatusLabel, formatRefineTypeLabel } from '../src/utils/statusDisplay';
import { TERMINOLOGY } from '../src/constants/terminology';
import { UI_LABELS, GUARDIAN_MODAL_TITLE } from '../src/constants/uiLabels';
import { UI_TOKENS } from '../src/constants/uiTokens';

interface ResourceManagementProps {
  user: User;
  resources: MiningResource[];
  logs?: ValueCreationLog[];
  dtcbLogs?: ValueCreationLog[];
  transactions?: InternalTransaction[];
  managedUsers?: User[];
  onAddResource: (res: MiningResource) => Promise<any> | void;
  onAddResources?: (resources: MiningResource[]) => Promise<any> | void;
  onUpdateResource: (res: MiningResource) => Promise<any> | void;
  onDeleteResource: (id: string) => Promise<boolean> | void;
  units: string[];
  systemConfig?: SystemConfig;
}

const ResourceManagement: React.FC<ResourceManagementProps> = ({ 
  resources, 
  logs = [], 
  dtcbLogs = [],
  transactions = [],
  managedUsers = [],
  onAddResource, 
  onAddResources,
  onUpdateResource, 
  onDeleteResource, 
  user, 
  units,
  systemConfig
}) => {
  const { t } = useTerms();
  const canExport = useMemo(() => canExportExcel(user, systemConfig), [user, systemConfig]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const { modalState, showAlert, showConfirm, closeModal } = useCityGuardianModal();
  const [newMiningId, setNewMiningId] = useState('');
  const [selectedType, setSelectedType] = useState<RefineType | null>(null);
  const [revenueCapacity, setRevenueCapacity] = useState<number>(1000);
  const [valueCapacity, setValueCapacity] = useState<number>(1000);
  const [assigneeRevenue, setAssigneeRevenue] = useState('');
  const [assigneeValue, setAssigneeValue] = useState('');
  const [description, setDescription] = useState<string>('');
  const [customRevenueFactor, setCustomRevenueFactor] = useState<number | undefined>(undefined);
  const [customValueFactor, setCustomValueFactor] = useState<number | undefined>(undefined);
  const [category, setCategory] = useState<'100%' | '据实'>('100%');
  const [refineTypeFactors, setRefineTypeFactors] = useState<Record<string, { customRevenueFactor?: number; customValueFactor?: number }>>({});
  const [revenueQuotaInput, setRevenueQuotaInput] = useState<string>('');
  const [valueQuotaInput, setValueQuotaInput] = useState<string>('');
  const [totalMonths, setTotalMonths] = useState<number>(12);
  const [monthN, setMonthN] = useState<number>(1);

  // 批量导入状态
  const [importLoading, setImportLoading] = useState(false);
  const [failedImportRows, setFailedImportRows] = useState<FailedImportRow[]>([]);
  const [pendingImportResources, setPendingImportResources] = useState<MiningResource[]>([]);
  const [isImportResultModalOpen, setIsImportResultModalOpen] = useState(false);
  const [isImportConfirmPending, setIsImportConfirmPending] = useState(false);
  const [isPersistingImport, setIsPersistingImport] = useState(false);
  const [importPersistCount, setImportPersistCount] = useState(0);
  const [persistSeconds, setPersistSeconds] = useState(0);

  // 批量导入落库计时器
  useEffect(() => {
    let timer: any = null;
    if (isPersistingImport) {
      setPersistSeconds(0);
      timer = setInterval(() => {
        setPersistSeconds((prev) => prev + 1);
      }, 1000);
    } else {
      setPersistSeconds(0);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [isPersistingImport]);

  const handleDownloadTemplate = () => {
    const templateData = [{
      '项目编号': 'R001',
      '提炼类型': RefineType.Enterprise,
      '款初': 100000,
      '产初': 100000,
      '收款指派': units[0] || '默认单元',
      '产值指派': units[0] || '默认单元',
      '核算类别': '100%',
      '摘要': '示例项目说明(选填)'
    }];
    const worksheet = XLSX.utils.json_to_sheet(templateData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, '项目资源模板');
    exportWorkbook(workbook, '项目资源导入模板.xlsx');
  };

  const handleDownloadFailedRows = () => {
    if (failedImportRows.length === 0) return;
    const dataToExport = failedImportRows.map(row => ({
      '行号': row.lineNum,
      '项目编号': row.miningId,
      '提炼类型': row.raw['提炼类型'] || row.raw['类型'] || '',
      '款初(原始)': row.raw['款初'] ?? row.raw['收款上限'] ?? row.raw['收款额度'] ?? '',
      '产初(原始)': row.raw['产初'] ?? row.raw['产值上限'] ?? row.raw['产值额度'] ?? '',
      '收款指派': row.raw['收款指派'] || row.raw['执行单元'] || '',
      '产值指派': row.raw['产值指派'] || row.raw['执行单元'] || '',
      '核算类别': row.raw['核算类别'] || '',
      '摘要': row.raw['摘要'] || row.raw['备注'] || '',
      '失败原因': row.reason
    }));
    const worksheet = XLSX.utils.json_to_sheet(dataToExport);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "导入失败明细");
    exportWorkbook(workbook, buildExcelFilename("项目资源批量导入失败明细"));
  };

  const handleConfirmExecuteImport = async () => {
    if (pendingImportResources.length === 0) return;
    setIsImportResultModalOpen(false);
    setIsImportConfirmPending(true);
    setIsPersistingImport(true);
    setImportPersistCount(pendingImportResources.length);

    try {
      const saveOperation = async () => {
        if (onAddResources) {
          await onAddResources(pendingImportResources);
        } else {
          for (const r of pendingImportResources) {
            await onAddResource(r);
          }
        }
      };

      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => reject(new Error('TIMEOUT_60S')), 60000);
      });

      await Promise.race([saveOperation(), timeoutPromise]);
      toast.success(`批量导入完成：新增 ${pendingImportResources.length} 个项目资源`);
      setPendingImportResources([]);
      setFailedImportRows([]);
    } catch (err: any) {
      console.error('批量导入矿山资源失败:', err);
      if (err?.message === 'TIMEOUT_60S' || String(err?.message || '').includes('timeout')) {
        toast.error('批量导入落库超时（60秒）或网络异常，请刷新核对，切勿重复提交！');
      } else {
        toast.error(err?.message || '批量导入落库失败，请重试');
      }
    } finally {
      setIsPersistingImport(false);
      setIsImportConfirmPending(false);
    }
  };

  const handleResourceImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > EXCEL_IMPORT_MAX_BYTES) {
      showAlert('文件过大，最大支持 10MB');
      if (e.target) e.target.value = '';
      return;
    }

    setImportLoading(true);
    try {
      const arrayBuffer = await file.arrayBuffer();
      const workbook = XLSX.read(arrayBuffer, { type: 'array' });
      const sheetName = workbook.SheetNames[0];
      const sheet = workbook.Sheets[sheetName];
      const rawRows = XLSX.utils.sheet_to_json(sheet) as any[];

      if (rawRows.length > EXCEL_IMPORT_MAX_ROWS) {
        showAlert('导入数据超过 5000 行，请拆分后导入');
        return;
      }

      const cleanedRows = rawRows.map(rawRow => {
        const cleanObj: Record<string, any> = {};
        Object.keys(rawRow || {}).forEach(key => {
          const cleanKey = key.replace(/^\uFEFF/, '').trim();
          cleanObj[cleanKey] = rawRow[key];
        });
        return cleanObj;
      });

      const failedRows: FailedImportRow[] = [];
      const pendingList: MiningResource[] = [];
      const seenInFileIds = new Set<string>();

      for (let i = 0; i < cleanedRows.length; i++) {
        const row = cleanedRows[i];
        const lineNum = i + 2;

        const idRaw = row['项目编号'] ?? row['矿山编号'] ?? row['ID'];
        if (idRaw === undefined || idRaw === null || String(idRaw).trim() === '') {
          failedRows.push({
            lineNum,
            miningId: '未填写',
            raw: row,
            reason: '缺少项目编号'
          });
          continue;
        }

        const id = String(idRaw).trim();

        if (seenInFileIds.has(id)) {
          failedRows.push({
            lineNum,
            miningId: id,
            raw: row,
            reason: '文件内存在重复的项目编号'
          });
          continue;
        }

        if (resources.some(r => r.id === id)) {
          failedRows.push({
            lineNum,
            miningId: id,
            raw: row,
            reason: '系统中已存在该项目编号'
          });
          continue;
        }

        const rawRevCap = Number(row['款初'] ?? row['收款上限'] ?? row['收款额度'] ?? 0);
        const rawValCap = Number(row['产初'] ?? row['产值上限'] ?? row['产值额度'] ?? 0);

        if (isNaN(rawRevCap) || isNaN(rawValCap) || (rawRevCap <= 0 && rawValCap <= 0)) {
          failedRows.push({
            lineNum,
            miningId: id,
            raw: row,
            reason: '额度无效（款初与产初须大于0）'
          });
          continue;
        }

        const assRev = row['收款指派'] || row['执行单元'] || units[0];
        const assVal = row['产值指派'] || row['执行单元'] || units[0];

        if (!assRev && !assVal) {
          failedRows.push({
            lineNum,
            miningId: id,
            raw: row,
            reason: '缺少经营单元指派'
          });
          continue;
        }

        seenInFileIds.add(id);

        const type = row['提炼类型'] || row['类型'] || RefineType.Enterprise;
        const revCap = mineInitialNetAmount(rawRevCap);
        const valCap = mineInitialNetAmount(rawValCap);
        const cat = row['核算类别'] || '100%';
        const desc = row['摘要'] || row['备注'] || row['说明'] || undefined;

        const newRes: MiningResource = {
          id,
          initialRevenueCapacity: revCap,
          initialValueCapacity: valCap,
          initialRevenueLimit: revCap,
          initialValueLimit: valCap,
          types: [type as RefineType],
          revenueCapacity: revCap,
          valueCapacity: valCap,
          minedRevenue: 0,
          minedValue: 0,
          assignedTo: assRev,
          assignedToRevenue: assRev,
          assignedToValue: assVal,
          description: desc ? String(desc).trim() : undefined,
          incentiveOutput5: 0,
          incentiveCollection2: 0,
          category: cat as '100%' | '据实',
          projectStatus: ProjectStatus.InProgress,
          version: 1,
          isPaused: false,
          totalMonths: 12,
          rhythmMonthN: 1,
          monthlyQuota: undefined,
          monthlyUsed: 0,
          quotas: assRev === assVal 
            ? [{ centerId: assRev, revenueQuota: revCap, valueQuota: valCap, minedRevenue: 0, minedValue: 0 }]
            : [
                { centerId: assRev, revenueQuota: revCap, valueQuota: 0, minedRevenue: 0, minedValue: 0 },
                { centerId: assVal, revenueQuota: 0, valueQuota: valCap, minedRevenue: 0, minedValue: 0 }
              ],
          pendingValue: 0,
          confirmedValue: 0,
          unconfirmedValue: valCap,
          valueDepleted: false,
          pendingRevenue: 0,
          confirmedRevenue: 0,
          unconfirmedRevenue: revCap,
          revenueDepleted: false,
        };

        pendingList.push(newRes);
      }

      if (pendingList.length === 0 && failedRows.length === 0) {
        showAlert('文件为空或无数据');
      } else {
        setPendingImportResources(pendingList);
        setFailedImportRows(failedRows);
        setIsImportResultModalOpen(true);
      }
    } catch (err: any) {
      console.error('解析 Excel 文件失败:', err);
      showAlert('解析 Excel 文件失败，请检查文件格式。');
    } finally {
      setImportLoading(false);
      if (e.target) e.target.value = '';
    }
  };

  // 按矿山编号查询相关状态
  const [searchMiningId, setSearchMiningId] = useState('');
  const [queriedMiningId, setQueriedMiningId] = useState<string | null>(null);
  const [businessMonth, setBusinessMonth] = useState<string>(getLocalMonthString());
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [isCustomQueryOpen, setIsCustomQueryOpen] = useState(false);
  const [customStatusFilter, setCustomStatusFilter] = useState('');

  const isNpcxie = user.role === Role.npcxie || user.category === 'NPC';
  const isAdmin = isSystemAdmin(user);
  const canQuery = isAdmin || isNpcxie;
  const [selectedUnitFilter, setSelectedUnitFilter] = useState<string>('');
  const [viewMode, setViewMode] = useState<'card' | 'list'>('card');

  const [appliedFilters, setAppliedFilters] = useState({
    businessMonth: getLocalMonthString(),
    selectedUnitFilter: '',
    customStatusFilter: ''
  });

  const handleApplyCustomQuery = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setAppliedFilters({
      businessMonth,
      selectedUnitFilter,
      customStatusFilter
    });
  };

  const filteredResources = useMemo(() => {
    return resources.filter(res => {
      if (appliedFilters.selectedUnitFilter) {
        const uf = appliedFilters.selectedUnitFilter.toLowerCase();
        if (
          !res.assignedTo?.toLowerCase().includes(uf) &&
          !res.assignedToRevenue?.toLowerCase().includes(uf) &&
          !res.assignedToValue?.toLowerCase().includes(uf)
        ) {
          return false;
        }
      }
      if (appliedFilters.customStatusFilter) {
        const sf = appliedFilters.customStatusFilter.toLowerCase();
        const { status } = deriveProjectStatus(res);
        const statusLabel = formatProjectStatusLabel(status);
        if (!status.toLowerCase().includes(sf) && !statusLabel.toLowerCase().includes(sf)) {
          return false;
        }
      }
      return true;
    });
  }, [resources, appliedFilters.selectedUnitFilter, appliedFilters.customStatusFilter]);

  const isDepleted = useMemo(() => {
    if (!editingId) return false;
    const res = resources.find(r => r.id === editingId);
    if (!res) return false;
    // 累计录入 = 已确权 + 待确权 + 入库
    const currentLogged = res.confirmedValue + res.pendingValue + res.minedValue;
    return currentLogged >= res.valueCapacity;
  }, [editingId, resources]);

  useEffect(() => {
    if (newMiningId && !editingId) {
      const prefix = newMiningId.charAt(0).toUpperCase();
      if (prefix === 'A') setSelectedType(RefineType.Enterprise);
      else if (prefix === 'B') setSelectedType(RefineType.Bidding);
      else if (prefix === 'C') setSelectedType(RefineType.OccHealth);
    }
  }, [newMiningId, editingId]);

  // 全盘状态计数（进行中 / 待封存 / 已结案）
  const statusCounts = useMemo(() => {
    const counts = {
      进行中: 0,
      待封存: 0,
      已结案: 0,
    };
    filteredResources.forEach(r => {
      const { status } = deriveProjectStatus(r);
      if (status === '进行中') counts['进行中']++;
      else if (status === '待封存') counts['待封存']++;
      else if (status === '已结案') counts['已结案']++;
    });
    return counts;
  }, [filteredResources]);

  // 全盘价值流四象限汇总（严格调用 aggregateMiningQuadrantsFromLogs 汇总当前页所有矿）
  const overallQuadrants = useMemo(() => {
    return aggregateMiningQuadrantsFromLogs(logs, filteredResources, undefined, appliedFilters.selectedUnitFilter, managedUsers);
  }, [logs, filteredResources, appliedFilters.selectedUnitFilter, managedUsers]);

  // 改款初或切换提炼类型：以当前比例为准重算收款额度（避免基数一变把比例漂掉）
  useEffect(() => {
    const revFactor = selectedType ? refineTypeFactors[selectedType]?.customRevenueFactor : undefined;
    if (revFactor !== undefined) {
      const baseRev = Math.max(0, Math.round(Number(revenueCapacity) || 0));
      setRevenueQuotaInput(String(Math.round(baseRev * revFactor)));
    } else {
      setRevenueQuotaInput('');
    }
  }, [revenueCapacity, selectedType]);

  // 改产初或切换提炼类型：以当前比例为准重算产值额度（避免基数一变把比例漂掉）
  useEffect(() => {
    const valFactor = selectedType ? refineTypeFactors[selectedType]?.customValueFactor : undefined;
    if (valFactor !== undefined) {
      const baseVal = Math.max(0, Math.round(Number(valueCapacity) || 0));
      setValueQuotaInput(String(Math.round(baseVal * valFactor)));
    } else {
      setValueQuotaInput('');
    }
  }, [valueCapacity, selectedType]);

  const handleEdit = (res: MiningResource) => {
    const firstType = res.types[0] || null;
    setEditingId(res.id);
    setNewMiningId(res.id);
    setSelectedType(firstType);
    // 统一步骤：UI 显示为业务下达款初/产初基准，存库为 0.933 提纯后净值 (优先读 initial* 避免读错字段)
    const initialRev = getInitialRevenueCapacity(res);
    const initialVal = getInitialValueCapacity(res);
    const revCapDisplay = roundMoney(initialRev / 0.933);
    // 产值侧与收款侧对称：库存已是提纯净值，表单展示产初时用 ÷0.933 反推；
    // 兼容保护：若为未校准历史存量（产初仍为原始下达数，如 initialVal ≈ round(initialRev / 0.933)），则直接使用该下达数，避免二次反推
    const isLegacyUnpurifiedVal = initialRev > 0 && initialVal > 0 && (
      Math.abs(initialVal - Math.round(initialRev / 0.933)) <= 3 ||
      (initialVal > initialRev && Math.abs(Math.round(initialVal * 0.933) - initialRev) <= 3)
    );
    const valCapDisplay = isLegacyUnpurifiedVal ? roundMoney(initialVal) : roundMoney(initialVal / 0.933);
    setRevenueCapacity(revCapDisplay);
    setValueCapacity(valCapDisplay);
    setAssigneeRevenue(res.assignedToRevenue || res.assignedTo || '');
    setAssigneeValue(res.assignedToValue || res.assignedTo || '');
    setDescription(res.description || '');
    setCustomRevenueFactor(res.customRevenueFactor);
    setCustomValueFactor(res.customValueFactor);
    const nextFactors = res.refineTypeFactors || {};
    setRefineTypeFactors(nextFactors);
    const revFactor = firstType ? nextFactors[firstType]?.customRevenueFactor : undefined;
    const valFactor = firstType ? nextFactors[firstType]?.customValueFactor : undefined;
    setRevenueQuotaInput(revFactor !== undefined ? String(Math.round(Math.max(0, revCapDisplay) * revFactor)) : '');
    setValueQuotaInput(valFactor !== undefined ? String(Math.round(Math.max(0, valCapDisplay) * valFactor)) : '');
    setCategory(res.category || '100%');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setNewMiningId('');
    setSelectedType(null);
    setRevenueCapacity(1000);
    setValueCapacity(1000);
    setAssigneeRevenue('');
    setAssigneeValue('');
    setDescription('');
    setCustomRevenueFactor(undefined);
    setCustomValueFactor(undefined);
    setRefineTypeFactors({});
    setRevenueQuotaInput('');
    setValueQuotaInput('');
    setCategory('100%');
  };

  const handleDelete = (id: string) => {
    if (!isAdmin) {
      showAlert('权限不足：仅系统管理员有权执行此操作。');
      return;
    }
    showConfirm(
      `删除后该项目 [${id}] 及其关联数据将不可恢复，确定删除？`,
      async () => {
        await onDeleteResource(id);
      },
      undefined,
      '确认删除',
      '取消'
    );
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!isNpcxie && !isAdmin) {
      showAlert('权限不足：您无权下达项目资源指令。');
      return;
    }

    if (!newMiningId || !selectedType || !assigneeRevenue || !assigneeValue) {
      showAlert('请完整填写项目资源分配参数。');
      return;
    }

    const activeTypeFactors = selectedType ? refineTypeFactors[selectedType] : undefined;
    const activeRevFactor = activeTypeFactors?.customRevenueFactor ?? customRevenueFactor;
    const activeValFactor = activeTypeFactors?.customValueFactor ?? customValueFactor;

    if (activeRevFactor !== undefined && (activeRevFactor < 0 || activeRevFactor > 1)) {
      showAlert('异常输入拦截：自定义收款比例必须在 0 到 1 之间。');
      return;
    }

    if (activeValFactor !== undefined && (activeValFactor < 0 || activeValFactor > 1)) {
      showAlert('异常输入拦截：自定义产值比例必须在 0 到 1 之间。');
      return;
    }

    if ((activeRevFactor ?? 0) + (activeValFactor ?? 0) > 1 + 1e-6) {
      showAlert('异常输入拦截：收款比例 + 产值比例不能超过 1（100%）。');
      return;
    }

    for (const [tKey, pair] of Object.entries(refineTypeFactors)) {
      const rF = pair?.customRevenueFactor ?? 0;
      const vF = pair?.customValueFactor ?? 0;
      if (rF + vF > 1 + 1e-6) {
        showAlert(`异常输入拦截：【${tKey}】的收款比例 + 产值比例合计（${((rF + vF) * 100).toFixed(2).replace(/\.?0+$/, '')}%）超过 100%，请修正后再保存。`);
        return;
      }
    }

    if (!editingId && resources.some(r => r.id === newMiningId)) {
      showAlert(`冲突：项目编号 [${newMiningId}] 已存在。`);
      return;
    }

    const existingResource = editingId ? resources.find(r => r.id === editingId) : null;

    // 节奏控制算法实现 (仅战略性外派适用)
    const isOutsourced = selectedType === RefineType.Outsourced;
    let authorizedQuota = undefined;
    
    // 统一步骤（SSOT）：款初与产初双轨存库均为提纯后净值（一律使用 mineInitialNetAmount ×0.933 提纯后存库，严禁产值按 1:1 未提纯数存库）
    const purifiedRevenueCapacity = mineInitialNetAmount(revenueCapacity);
    const purifiedValueCapacity = mineInitialNetAmount(valueCapacity);

    const currentLogged = existingResource ? (existingResource.confirmedValue + existingResource.pendingValue + existingResource.minedValue) : 0;

    if (isOutsourced) {
      const baseLimit = purifiedValueCapacity / (totalMonths || 1);
      const monthlyDynamicLimit = baseLimit * monthN * 1.1;
      const globalRemaining = Math.max(0, purifiedValueCapacity - currentLogged);
      authorizedQuota = roundMoney(Math.min(monthlyDynamicLimit, globalRemaining));
    }

    // 处理配额同步 (如果已有配额，同步更新主指派单元对应的配额)
    let updatedQuotas = existingResource?.quotas;
    if (!updatedQuotas || updatedQuotas.length === 0) {
      updatedQuotas = assigneeRevenue === assigneeValue 
        ? [{ centerId: assigneeRevenue, revenueQuota: purifiedRevenueCapacity, valueQuota: purifiedValueCapacity, minedRevenue: 0, minedValue: 0 }]
        : [
            { centerId: assigneeRevenue, revenueQuota: purifiedRevenueCapacity, valueQuota: 0, minedRevenue: 0, minedValue: 0 },
            { centerId: assigneeValue, revenueQuota: 0, valueQuota: purifiedValueCapacity, minedRevenue: 0, minedValue: 0 }
          ];
    } else if (updatedQuotas.length === 1 && (updatedQuotas[0].centerId === assigneeRevenue || updatedQuotas[0].centerId === (existingResource?.assignedToRevenue || existingResource?.assignedTo))) {
      if (assigneeRevenue === assigneeValue) {
        updatedQuotas = [{
          centerId: assigneeRevenue,
          revenueQuota: purifiedRevenueCapacity,
          valueQuota: purifiedValueCapacity,
          minedRevenue: updatedQuotas[0].minedRevenue || 0,
          minedValue: updatedQuotas[0].minedValue || 0,
        }];
      } else {
        updatedQuotas = [
          { centerId: assigneeRevenue, revenueQuota: purifiedRevenueCapacity, valueQuota: 0, minedRevenue: updatedQuotas[0].minedRevenue || 0, minedValue: 0 },
          { centerId: assigneeValue, revenueQuota: 0, valueQuota: purifiedValueCapacity, minedRevenue: 0, minedValue: updatedQuotas[0].minedValue || 0 }
        ];
      }
    } else if (updatedQuotas.length === 2 && assigneeRevenue !== assigneeValue && updatedQuotas.some(q => q.centerId === (existingResource?.assignedToRevenue || existingResource?.assignedTo || assigneeRevenue)) && updatedQuotas.some(q => q.centerId === (existingResource?.assignedToValue || existingResource?.assignedTo || assigneeValue))) {
      updatedQuotas = updatedQuotas.map(q => {
        if (q.centerId === assigneeRevenue || q.centerId === (existingResource?.assignedToRevenue || existingResource?.assignedTo)) {
          return { ...q, centerId: assigneeRevenue, revenueQuota: purifiedRevenueCapacity, valueQuota: 0 };
        }
        if (q.centerId === assigneeValue || q.centerId === (existingResource?.assignedToValue || existingResource?.assignedTo)) {
          return { ...q, centerId: assigneeValue, revenueQuota: 0, valueQuota: purifiedValueCapacity };
        }
        return q;
      });
    }

    const resourceData: MiningResource = {
      id: newMiningId,
      initialRevenueCapacity: purifiedRevenueCapacity,
      initialValueCapacity: purifiedValueCapacity,
      initialRevenueLimit: purifiedRevenueCapacity,
      initialValueLimit: purifiedValueCapacity,
      types: [selectedType],
      revenueCapacity: purifiedRevenueCapacity,
      valueCapacity: purifiedValueCapacity,
      minedRevenue: existingResource ? existingResource.minedRevenue : 0,
      minedValue: existingResource ? existingResource.minedValue : 0,
      assignedTo: assigneeRevenue, // 保留兼容
      assignedToRevenue: assigneeRevenue,
      assignedToValue: assigneeValue,
      description: description.trim() || undefined,
      incentiveOutput5: existingResource ? (existingResource.incentiveOutput5 || 0) : 0,
      incentiveCollection2: existingResource ? (existingResource.incentiveCollection2 || 1) : 0,
      category: category,
      projectStatus: existingResource?.projectStatus ?? ProjectStatus.InProgress,
      customRevenueFactor: customRevenueFactor,
      customValueFactor: customValueFactor,
      refineTypeFactors: refineTypeFactors,
      version: existingResource ? (existingResource.version || 0) + 1 : 1,
      isPaused: (existingResource ? (existingResource.confirmedValue + existingResource.pendingValue + existingResource.minedValue) : 0) >= purifiedValueCapacity,
      totalMonths: totalMonths,
      rhythmMonthN: monthN,
      monthlyQuota: authorizedQuota,
      monthlyUsed: 0, // 重新点击指令按钮重置当月计数
      quotas: updatedQuotas,
      pendingValue: existingResource ? existingResource.pendingValue : 0,
      confirmedValue: existingResource ? existingResource.confirmedValue : 0,
      unconfirmedValue: existingResource ? Math.max(0, roundMoney(purifiedValueCapacity - (existingResource.confirmedValue || 0) - (existingResource.pendingValue || 0) - (existingResource.minedValue || 0))) : purifiedValueCapacity,
      valueDepleted: existingResource ? existingResource.valueDepleted : false,
      pendingRevenue: existingResource ? existingResource.pendingRevenue : 0,
      confirmedRevenue: existingResource ? existingResource.confirmedRevenue : 0,
      unconfirmedRevenue: existingResource ? Math.max(0, roundMoney(purifiedRevenueCapacity - (existingResource.confirmedRevenue || 0) - (existingResource.pendingRevenue || 0) - (existingResource.minedRevenue || 0))) : purifiedRevenueCapacity,
      revenueDepleted: existingResource ? existingResource.revenueDepleted : false,
    };

    const nextResources = editingId
      ? resources.map(r => r.id === editingId ? resourceData : r)
      : [...resources, resourceData];

    const actionText = editingId ? '保存项目指令' : '下达项目指令';
    const summaryConfirmText = description.trim() ? `\n【摘要】${description.trim()}` : '';
    showConfirm(
      `确定${actionText}？\n\n【项目编号】${newMiningId}\n【提炼类型】${selectedType}\n【收款指派】${assigneeRevenue}\n【产值指派】${assigneeValue}\n【款初】${formatMoney(purifiedRevenueCapacity)}\n【产初】${formatMoney(purifiedValueCapacity)}${summaryConfirmText}`,
      async () => {
        setIsSaving(true);
        try {
          if (editingId) {
            await onUpdateResource(resourceData);
          } else {
            await onAddResource(resourceData);
          }
          handleCancelEdit();
        } catch (err: any) {
          console.error('保存矿山指令失败:', err);
        } finally {
          setIsSaving(false);
        }
      }
    );
  };

  const exportToExcel = () => {
    if (!canExport) {
      toast.error(EXPORT_DISABLED_TOOLTIP);
      return;
    }
    const dataToExport = filteredResources.map(res => ({
      '项目编号': res.id,
      '提炼类型': res.types.join(', '),
      '款初': getInitialRevenueCapacity(res),
      '产初': getInitialValueCapacity(res),
      '已采收款': res.minedRevenue,
      '已采产值': res.minedValue,
      '收款指派': res.assignedToRevenue || res.assignedTo,
      '产值指派': res.assignedToValue || res.assignedTo,
      '摘要': res.description || '—',
      '核算类别': res.category || '100%',
      '项目状态': formatProjectStatusLabel(deriveProjectStatus(res).status)
    }));

    const worksheet = XLSX.utils.json_to_sheet(dataToExport);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "项目资源分配记录");
    exportWorkbook(workbook, buildExcelFilename("项目资源分配记录"));
  };

  const queriedResource = useMemo(() => {
    if (!queriedMiningId) return null;
    const norm = normalizeMiningId(queriedMiningId);
    return resources.find(r => normalizeMiningId(r.id) === norm) || null;
  }, [resources, queriedMiningId]);

  const handleQuerySearch = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const normalized = normalizeMiningId(searchMiningId);
    if (!normalized) {
      showAlert('请输入要查询的项目编号。');
      return;
    }
    const matched = resources.find(r => normalizeMiningId(r.id) === normalized);
    if (!matched) {
      showAlert('无此矿');
      setQueriedMiningId(null);
      return;
    }
    setQueriedMiningId(matched.id);
  };

  return (
    <div className="w-full space-y-4 md:space-y-6 lg:space-y-8 animate-in fade-in duration-500 pb-6">
      {/* 权限受控：仅系统管理员（Admin）与 npcxie 显示查询入口 */}
      {canQuery && (
        <Card
          title="按编号穿透查询"
          noPadding
        >
          <div className="p-4 md:p-6 space-y-4">
            {/* 搜索主区域 */}
            <form onSubmit={handleQuerySearch} className="flex items-center gap-3 w-full">
              <div className="relative flex-1">
                <input
                  type="text"
                  value={searchMiningId}
                  onChange={(e) => setSearchMiningId(e.target.value)}
                  placeholder="输入项目编号，例如 LH26AP00001"
                  className="w-full bg-white border border-slate-200 rounded-md px-3 py-2 text-[13px] font-bold text-slate-800 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 transition-all h-10 placeholder:text-[#94a3b8]"
                />
                {searchMiningId && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchMiningId('');
                      setQueriedMiningId(null);
                    }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs font-bold px-1 cursor-pointer"
                    title="清空"
                  >
                    ✕
                  </button>
                )}
              </div>
              <button
                type="submit"
                className="px-6 h-10 bg-slate-900 hover:bg-blue-600 active:scale-95 text-white font-black text-xs uppercase tracking-[2px] rounded-md shadow-sm transition-all shrink-0 cursor-pointer flex items-center justify-center"
              >
                查 询
              </button>
            </form>

            {/* 说明文字 */}
            <div className="bg-[#fafbfc] border-l-2 border-blue-600 p-3 rounded-md">
              <p className="text-[12px] text-slate-600 leading-relaxed">
                输入项目编号后，将穿透查询以下四块台账：主档、价值创造（jzcz）、动态消耗（dtcb）与内部交易（nbjy）。
              </p>
            </div>

            {/* 自定义查询折叠区 */}
            <div className="border-t border-slate-200 pt-1">
              <div
                onClick={() => setIsCustomQueryOpen(!isCustomQueryOpen)}
                className="flex items-center justify-between cursor-pointer py-2.5 px-1 text-[13px] font-medium text-slate-700 hover:text-blue-600 transition-colors select-none"
              >
                <div className="flex items-center space-x-3">
                  <span>自定义查询</span>
                  {isCustomQueryOpen && (
                    <button
                      type="button"
                      onClick={handleApplyCustomQuery}
                      className="px-3 py-0.5 bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-bold text-[11px] rounded shadow-sm transition-all cursor-pointer flex items-center justify-center whitespace-nowrap"
                    >
                      查询
                    </button>
                  )}
                </div>
                <span className="text-slate-400 text-xs">
                  {isCustomQueryOpen ? '▴' : '▾'}
                </span>
              </div>

              {isCustomQueryOpen && (
                <div className="pt-2 pb-1 space-y-2 animate-in fade-in duration-200">
                  <div className="flex items-center justify-between py-2 border-b border-dashed border-slate-200">
                    <label className="text-[13px] text-slate-600 font-medium">业务月份</label>
                    <input
                      type="month"
                      value={businessMonth}
                      onChange={(e) => setBusinessMonth(e.target.value)}
                      className="bg-white border border-slate-200 rounded-md px-3 py-2 text-[13px] font-mono text-slate-800 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 transition-all text-right cursor-pointer h-10"
                    />
                  </div>
                  <div className="flex items-center justify-between py-2 border-b border-dashed border-slate-200">
                    <label className="text-[13px] text-slate-600 font-medium">经营单元</label>
                    <input
                      type="text"
                      value={selectedUnitFilter}
                      onChange={(e) => setSelectedUnitFilter(e.target.value)}
                      placeholder="全部"
                      className="bg-white border border-slate-200 rounded-md px-3 py-2 text-[13px] text-slate-800 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 transition-all placeholder:text-[#94a3b8] w-48 text-right h-10"
                    />
                  </div>
                  <div className="flex items-center justify-between py-2">
                    <label className="text-[13px] text-slate-600 font-medium">项目状态</label>
                    <input
                      type="text"
                      value={customStatusFilter}
                      onChange={(e) => setCustomStatusFilter(e.target.value)}
                      placeholder="全部"
                      className="bg-white border border-slate-200 rounded-md px-3 py-2 text-[13px] text-slate-800 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 transition-all placeholder:text-[#94a3b8] w-48 text-right h-10"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </Card>
      )}

      {/* 穿透查询结果展示 (包含 1 矿山主档、2 价值创造、3 动态消耗、4 内部交易 与 Excel 导出) */}
      {canQuery && queriedResource && (
        <MiningResourceQueryView
          resource={queriedResource}
          resources={resources}
          logs={logs}
          dtcbLogs={dtcbLogs}
          transactions={transactions}
          managedUsers={managedUsers}
          user={user}
          systemConfig={systemConfig}
          onClose={() => {
            setQueriedMiningId(null);
            setSearchMiningId('');
          }}
        />
      )}

      {/* 矿山全盘总览卡片 */}
      {(() => {
        const rev = overallQuadrants.revenue;
        const val = overallQuadrants.value;

        const totalRevCap = (rev.capacity || 0) + (rev.mined || 0);
        const revDenom = totalRevCap || 1;
        const revPendingPct = (rev.pending / revDenom) * 100;
        const revConfirmedPct = (rev.confirmed / revDenom) * 100;
        const revUnconfirmedPct = (rev.unconfirmed / revDenom) * 100;
        const revMinedPct = (rev.mined / revDenom) * 100;
        const revProgressStr = (((rev.confirmed + rev.pending + rev.mined) / revDenom) * 100).toFixed(1);

        const totalValCap = (val.capacity || 0) + (val.mined || 0);
        const valDenom = totalValCap || 1;
        const valPendingPct = (val.pending / valDenom) * 100;
        const valConfirmedPct = (val.confirmed / valDenom) * 100;
        const valUnconfirmedPct = (val.unconfirmed / valDenom) * 100;
        const valMinedPct = (val.mined / valDenom) * 100;
        const valProgressStr = (((val.confirmed + val.pending + val.mined) / valDenom) * 100).toFixed(1);

        return (
          <Card className={`${UI_TOKENS.RADIUS_PANEL} p-6 md:p-8 bg-white border border-slate-100 shadow-md space-y-6`}>
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-black text-slate-900 tracking-tight flex items-center gap-2 uppercase">
                <span className="p-2 bg-blue-50 text-blue-600 rounded-xl">🌐</span>
                总览
              </h3>
              <span className="text-[10px] font-black text-slate-400 tracking-widest uppercase">
                共 {filteredResources.length} 个项目
              </span>
            </div>

            {/* 行 1: 状态 */}
            <div className="flex flex-wrap items-center gap-3 text-xs font-bold text-slate-700">
              <span className="text-slate-400 font-black uppercase tracking-wider text-[11px] shrink-0">状态：</span>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-50 text-blue-700 font-black">
                <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse"></span>
                {formatProjectStatusLabel('进行中')} {statusCounts['进行中']}
              </span>
              <span className="text-slate-300">·</span>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 text-amber-700 font-black">
                <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                {formatProjectStatusLabel('待封存')} {statusCounts['待封存']}
              </span>
              <span className="text-slate-300">·</span>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 text-slate-600 font-black">
                <span className="w-2 h-2 rounded-full bg-slate-400"></span>
                {formatProjectStatusLabel('已结案')} {statusCounts['已结案']}
              </span>
            </div>

            {/* 行 2: 全盘价值动态流 */}
            <div className="space-y-4 pt-4 border-t border-slate-100">
              <div className="flex items-center justify-between text-[11px] font-black uppercase tracking-wider text-slate-500 mb-2">
                <span>全盘{UI_LABELS.VALUE_FLOW}</span>
                <div className="flex items-center gap-3 text-[10px] text-slate-400 font-bold">
                  <span className="flex items-center gap-1"><span className="w-2 h-2 rounded bg-amber-400"></span>{UI_LABELS.PENDING}</span>
                  <span className="flex items-center gap-1"><span className="w-2 h-2 rounded bg-emerald-500"></span>{UI_LABELS.CONFIRMED}</span>
                  <span className="flex items-center gap-1"><span className="w-2 h-2 rounded bg-slate-300"></span>{UI_LABELS.UNCONFIRMED}</span>
                  <span className="flex items-center gap-1"><span className="w-2 h-2 rounded bg-blue-500"></span>{UI_LABELS.MINED}</span>
                </div>
              </div>

              {/* 收款全盘条 */}
              <div className="space-y-1.5">
                 <div className="flex justify-between items-center text-xs font-black">
                   <div className="flex items-center gap-2 text-amber-600">
                     <span>收款轨</span>
                     <span className="text-[10px] font-bold text-slate-500 bg-amber-50 border border-amber-200/60 px-2 py-0.5 rounded-md">
                       款初: {formatMoney(totalRevCap)}
                     </span>
                   </div>
                   <span className="text-amber-600">{revProgressStr}%</span>
                 </div>
                 <div className="flex h-3 w-full bg-slate-100 rounded-full overflow-hidden shadow-inner">
                   <div style={{ width: `${revPendingPct}%` }} className="bg-amber-400 h-full transition-all" title={`待确权: ${formatMoney(rev.pending)}`} />
                   <div style={{ width: `${revConfirmedPct}%` }} className="bg-emerald-500 h-full transition-all" title={`已确权: ${formatMoney(rev.confirmed)}`} />
                   <div style={{ width: `${revUnconfirmedPct}%` }} className="bg-slate-300 h-full transition-all" title={`未确权: ${formatMoney(rev.unconfirmed)}`} />
                   <div style={{ width: `${revMinedPct}%` }} className="bg-blue-500 h-full transition-all" title={`${UI_LABELS.MINED}: ${formatMoney(rev.mined)}`} />
                 </div>
                 <div className="flex justify-between text-[10px] text-slate-400 font-bold px-1">
                   <span>待: {formatMoney(rev.pending)}</span>
                   <span>已: {formatMoney(rev.confirmed)}</span>
                   <span>未: {formatMoney(rev.unconfirmed)}</span>
                   <span>入: {formatMoney(rev.mined)}</span>
                 </div>
               </div>

               {/* 产值全盘条 */}
               <div className="space-y-1.5 pt-2">
                 <div className="flex justify-between items-center text-xs font-black">
                   <div className="flex items-center gap-2 text-emerald-600">
                     <span>产值轨</span>
                     <span className="text-[10px] font-bold text-slate-500 bg-emerald-50 border border-emerald-200/60 px-2 py-0.5 rounded-md">
                       产初: {formatMoney(totalValCap)}
                     </span>
                   </div>
                   <span className="text-emerald-600">{valProgressStr}%</span>
                 </div>
                 <div className="flex h-3 w-full bg-slate-100 rounded-full overflow-hidden shadow-inner">
                   <div style={{ width: `${valPendingPct}%` }} className="bg-amber-400 h-full transition-all" title={`待确权: ${formatMoney(val.pending)}`} />
                   <div style={{ width: `${valConfirmedPct}%` }} className="bg-emerald-500 h-full transition-all" title={`已确权: ${formatMoney(val.confirmed)}`} />
                   <div style={{ width: `${valUnconfirmedPct}%` }} className="bg-slate-300 h-full transition-all" title={`未确权: ${formatMoney(val.unconfirmed)}`} />
                   <div style={{ width: `${valMinedPct}%` }} className="bg-blue-500 h-full transition-all" title={`${UI_LABELS.MINED}: ${formatMoney(val.mined)}`} />
                 </div>
                 <div className="flex justify-between text-[10px] text-slate-400 font-bold px-1">
                   <span>待: {formatMoney(val.pending)}</span>
                   <span>已: {formatMoney(val.confirmed)}</span>
                   <span>未: {formatMoney(val.unconfirmed)}</span>
                   <span>入: {formatMoney(val.mined)}</span>
                 </div>
               </div>
            </div>
          </Card>
        );
      })()}

      {/* 资源分配表单 */}
      <Card className={`${UI_TOKENS.RADIUS_PANEL} p-6 md:p-8 relative overflow-hidden`}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between mb-6 pb-3 border-b border-slate-100 relative z-10 gap-3">
          <h3 className="text-base font-bold text-slate-900 tracking-tight">
            {editingId ? `编辑项目资源 (${editingId})` : '新增项目资源'}
          </h3>
          {editingId && (
            <button 
              type="button"
              onClick={handleCancelEdit} 
              disabled={isSaving}
              className="px-4 py-1.5 bg-slate-100 text-slate-600 font-semibold rounded-lg text-xs hover:bg-slate-200 self-start sm:self-auto disabled:opacity-50"
            >
              取消编辑
            </button>
          )}
        </div>
        
        <form onSubmit={handleAdd} className="space-y-6 md:space-y-8 relative z-10">
          {/* 表单字段横向单行排布 (不换行，支持窄屏横向滚动) */}
          <input
            id="excel-import-input"
            type="file"
            accept=".xlsx, .xls"
            className="hidden"
            disabled={importLoading || isPersistingImport || isImportConfirmPending || isImportResultModalOpen}
            onChange={handleResourceImport}
          />
          <div className="overflow-x-auto pb-2 custom-scrollbar">
            <div className="flex flex-row flex-nowrap items-start gap-4 w-full min-w-[996px]">
              {/* 项目编号 (唯一定量) */}
              <div className="flex flex-col gap-[6px] flex-[3.2] min-w-[360px]">
                <label className="text-xs font-bold leading-[20px] h-[20px] text-slate-500 tracking-wider flex items-center whitespace-nowrap shrink-0">
                  项目编号 (唯一定量)
                </label>
                <div className="flex items-center gap-2 w-full h-[36px] box-border">
                  <input
                    type="text"
                    value={newMiningId}
                    onChange={(e) => setNewMiningId(e.target.value)}
                    disabled={!!editingId}
                    className="flex-1 min-w-[110px] h-[36px] box-border bg-white border border-slate-200 rounded-md px-3 py-0 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 font-bold text-slate-800 transition-all placeholder:text-[#94a3b8] disabled:opacity-50"
                    placeholder="自动匹配项目编号"
                    title={newMiningId || '自动匹配项目编号'}
                    required
                  />
                  <button
                    type="button"
                    onClick={handleDownloadTemplate}
                    className="h-[36px] box-border px-2.5 bg-slate-50 text-slate-600 border border-slate-200 rounded-md font-bold hover:bg-slate-100 transition-all inline-flex items-center justify-center shadow-xs whitespace-nowrap shrink-0 cursor-pointer"
                    title="下载导入模板"
                  >
                    📄 模板
                  </button>
                  <button
                    type="button"
                    onClick={() => document.getElementById('excel-import-input')?.click()}
                    disabled={importLoading || isPersistingImport || isImportConfirmPending || isImportResultModalOpen}
                    className="h-[36px] box-border px-2.5 bg-blue-50 text-blue-600 border border-blue-200 rounded-md font-bold hover:bg-blue-100 transition-all inline-flex items-center justify-center shadow-xs whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    title={`批量导入${t('mining_resource', '项目资源')}`}
                  >
                    {importLoading ? '解析中...' : isPersistingImport ? '落库中...' : '📥 导入'}
                  </button>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value as '100%' | '据实')}
                    className="h-[36px] box-border min-w-[74px] shrink-0 bg-white border border-slate-200 rounded-md px-2 py-0 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 font-bold text-slate-800 transition-all cursor-pointer"
                    required
                  >
                    <option value="100%">100%</option>
                    <option value="据实">据实</option>
                  </select>
                </div>
              </div>

              {/* 款初 */}
              <div className="flex flex-col gap-[6px] flex-1 min-w-[96px]">
                <label className="text-xs font-bold leading-[20px] h-[20px] text-slate-500 tracking-wider flex items-center whitespace-nowrap shrink-0">
                  款初
                </label>
                <input
                  type="number"
                  value={revenueCapacity}
                  onChange={(e) => {
                    const nextVal = Number(e.target.value);
                    setRevenueCapacity(nextVal);
                    setValueCapacity(nextVal);
                  }}
                  className="w-full min-w-[80px] h-[36px] box-border bg-white border border-slate-200 rounded-md px-3 py-0 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 font-bold text-slate-900 font-mono tabular-nums transition-all"
                  min="0"
                  required
                />
              </div>

              {/* 产初 */}
              <div className="flex flex-col gap-[6px] flex-1 min-w-[96px]">
                <label className="text-xs font-bold leading-[20px] h-[20px] text-slate-500 tracking-wider flex items-center whitespace-nowrap shrink-0">
                  产初
                </label>
                <input
                  type="number"
                  value={valueCapacity}
                  onChange={(e) => setValueCapacity(Number(e.target.value))}
                  className="w-full min-w-[80px] h-[36px] box-border bg-white border border-slate-200 rounded-md px-3 py-0 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 font-bold text-slate-900 font-mono tabular-nums transition-all"
                  min="0"
                  required
                />
              </div>

              {/* 收款指派 */}
              <div className="flex flex-col gap-[6px] flex-[1.2] min-w-[112px]">
                <label className="text-xs font-bold leading-[20px] h-[20px] text-slate-500 tracking-wider flex items-center whitespace-nowrap shrink-0">
                  收款指派
                </label>
                <select
                  value={assigneeRevenue}
                  onChange={(e) => setAssigneeRevenue(e.target.value)}
                  className="w-full min-w-[100px] h-[36px] box-border bg-white border border-slate-200 rounded-md px-2.5 py-0 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 font-bold text-slate-800 transition-all cursor-pointer"
                  required
                >
                  <option value="">选择...</option>
                  {units.map(center => (
                    <option key={center} value={center}>{center}</option>
                  ))}
                </select>
              </div>

              {/* 产值指派 */}
              <div className="flex flex-col gap-[6px] flex-[1.2] min-w-[112px]">
                <label className="text-xs font-bold leading-[20px] h-[20px] text-slate-500 tracking-wider flex items-center whitespace-nowrap shrink-0">
                  产值指派
                </label>
                <select
                  value={assigneeValue}
                  onChange={(e) => setAssigneeValue(e.target.value)}
                  className="w-full min-w-[100px] h-[36px] box-border bg-white border border-slate-200 rounded-md px-2.5 py-0 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 font-bold text-slate-800 transition-all cursor-pointer"
                  required
                >
                  <option value="">选择...</option>
                  {units.map(center => (
                    <option key={center} value={center}>{center}</option>
                  ))}
                </select>
              </div>

              {/* 摘要 (选填，产值指派右侧) */}
              <div className="flex flex-col gap-[6px] flex-[1.8] min-w-[140px]">
                <label className="text-xs font-bold leading-[20px] h-[20px] text-slate-500 tracking-wider flex items-center justify-between gap-2 whitespace-nowrap shrink-0">
                  <span>摘要</span>
                  <span className="text-slate-400 font-normal leading-[20px]">选填</span>
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full min-w-[120px] h-[36px] box-border bg-white border border-slate-200 rounded-md px-3 py-0 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 font-bold text-slate-800 transition-all placeholder:text-[#94a3b8]"
                  placeholder="项目备注/摘要说明"
                  title={description || '项目备注/摘要说明'}
                />
              </div>
            </div>
          </div>

            {(() => {
              const currentRevenueFactor = selectedType ? refineTypeFactors[selectedType]?.customRevenueFactor : undefined;
              const currentValueFactor = selectedType ? refineTypeFactors[selectedType]?.customValueFactor : undefined;
              const baseRevenueCap = Math.max(0, Math.round(Number(revenueCapacity) || 0));
              const baseValueCap = Math.max(0, Math.round(Number(valueCapacity) || 0));

              const maxAllowedRevRatio = Number(Math.max(0, 1 - (currentValueFactor ?? 0)).toFixed(4));
              const maxAllowedValRatio = Number(Math.max(0, 1 - (currentRevenueFactor ?? 0)).toFixed(4));

              // 计算对侧精确比例（若对侧由整数额度录入，消除 4 位小数四舍五入导致的 9999 尾差，使 10000+20000=30000 刚好等于 1）
              const exactValRatio =
                currentValueFactor === undefined
                  ? 0
                  : valueQuotaInput !== '' &&
                    baseValueCap > 0 &&
                    Number((Number(valueQuotaInput) / baseValueCap).toFixed(4)) === currentValueFactor
                  ? Number(valueQuotaInput) / baseValueCap
                  : currentValueFactor;

              const exactRevRatio =
                currentRevenueFactor === undefined
                  ? 0
                  : revenueQuotaInput !== '' &&
                    baseRevenueCap > 0 &&
                    Number((Number(revenueQuotaInput) / baseRevenueCap).toFixed(4)) === currentRevenueFactor
                  ? Number(revenueQuotaInput) / baseRevenueCap
                  : currentRevenueFactor;

              const maxAllowedRevQuota = Math.min(
                baseRevenueCap,
                Math.max(
                  Math.round(baseRevenueCap * maxAllowedRevRatio),
                  Math.round(baseRevenueCap * Math.max(0, 1 - exactValRatio))
                )
              );
              const maxAllowedValQuota = Math.min(
                baseValueCap,
                Math.max(
                  Math.round(baseValueCap * maxAllowedValRatio),
                  Math.round(baseValueCap * Math.max(0, 1 - exactRevRatio))
                )
              );

              const usedRatio = Number(((currentRevenueFactor ?? 0) + (currentValueFactor ?? 0)).toFixed(4));
              const remRatio = Number(Math.max(0, 1 - usedRatio).toFixed(4));
              const formatPct = (r: number) => (r * 100).toFixed(2).replace(/\.?0+$/, '');
              const revPctText = formatPct(currentRevenueFactor ?? 0);
              const valPctText = formatPct(currentValueFactor ?? 0);
              const usedPctText = formatPct(usedRatio);
              const remPctText = formatPct(remRatio);
              const isOverLimit = usedRatio > 1 + 1e-6;
              const isFullLimit = !isOverLimit && remRatio <= 1e-6 && (currentRevenueFactor !== undefined || currentValueFactor !== undefined);

              const handleUpdateRefineFactor = (type: RefineType, key: 'customRevenueFactor' | 'customValueFactor', val: number | undefined) => {
                setRefineTypeFactors(prev => {
                  const existing = prev[type] || {};
                  const otherKey = key === 'customRevenueFactor' ? 'customValueFactor' : 'customRevenueFactor';
                  const otherVal = existing[otherKey] ?? 0;
                  const maxAllowed = Number(Math.max(0, 1 - otherVal).toFixed(4));
                  let safeVal = val;
                  if (val !== undefined) {
                    safeVal = Number(Math.max(0, Math.min(maxAllowed, val)).toFixed(4));
                  }
                  const updated = { ...existing, [key]: safeVal };
                  return {
                    ...prev,
                    [type]: updated
                  };
                });
              };

              // 方式 A（收款）：输比例 -> 受 1 - 产值比例 约束 -> 算额度 = round(款初 × 比例)
              const handleRevenueRatioChange = (type: RefineType, val: number | undefined) => {
                if (val === undefined || isNaN(val)) {
                  handleUpdateRefineFactor(type, 'customRevenueFactor', undefined);
                  setRevenueQuotaInput('');
                  return;
                }
                const roundedInput = Number(Math.max(0, val).toFixed(4));
                const clamped = Math.max(0, Math.min(maxAllowedRevRatio, roundedInput));
                if (roundedInput > maxAllowedRevRatio + 1e-6) {
                  toast.warning(`收款比例 + 产值比例不能超过 1，收款比例已限制为剩余上限 ${formatPct(maxAllowedRevRatio)}%`, { id: 'ratio-sum-limit' });
                }
                const safeRatio = Number(clamped.toFixed(4));
                handleUpdateRefineFactor(type, 'customRevenueFactor', safeRatio);
                if (Math.abs(safeRatio - maxAllowedRevRatio) <= 1e-6 && currentValueFactor !== undefined) {
                  setRevenueQuotaInput(String(maxAllowedRevQuota));
                } else {
                  setRevenueQuotaInput(String(Math.round(baseRevenueCap * safeRatio)));
                }
              };

              // 方式 B（收款）：输额度 -> 受款初与剩余可分额度约束 -> 算比例 = clamp(额度 / 款初, 0, maxAllowedRevRatio)
              const handleRevenueQuotaChange = (type: RefineType, rawText: string) => {
                if (rawText.trim() === '') {
                  setRevenueQuotaInput('');
                  handleUpdateRefineFactor(type, 'customRevenueFactor', undefined);
                  return;
                }
                const parsed = Math.round(Number(rawText));
                if (isNaN(parsed)) return;
                const nonNegativeQuota = Math.max(0, Math.min(baseRevenueCap, parsed));
                if (nonNegativeQuota > maxAllowedRevQuota) {
                  toast.warning(`收款比例 + 产值比例不能超过 1，收款额度已限制为剩余上限 ${formatMoney(maxAllowedRevQuota)}`, { id: 'ratio-sum-limit' });
                  handleUpdateRefineFactor(type, 'customRevenueFactor', maxAllowedRevRatio);
                  setRevenueQuotaInput(String(maxAllowedRevQuota));
                  return;
                }
                const rawRatio = baseRevenueCap > 0 ? nonNegativeQuota / baseRevenueCap : 0;
                const safeRatio = Number(Math.max(0, Math.min(maxAllowedRevRatio, rawRatio)).toFixed(4));
                setRevenueQuotaInput(String(nonNegativeQuota));
                handleUpdateRefineFactor(type, 'customRevenueFactor', safeRatio);
              };

              // 方式 A（产值）：输比例 -> 受 1 - 收款比例 约束 -> 算额度 = round(产初 × 比例)
              const handleValueRatioChange = (type: RefineType, val: number | undefined) => {
                if (val === undefined || isNaN(val)) {
                  handleUpdateRefineFactor(type, 'customValueFactor', undefined);
                  setValueQuotaInput('');
                  return;
                }
                const roundedInput = Number(Math.max(0, val).toFixed(4));
                const clamped = Math.max(0, Math.min(maxAllowedValRatio, roundedInput));
                if (roundedInput > maxAllowedValRatio + 1e-6) {
                  toast.warning(`收款比例 + 产值比例不能超过 1，产值比例已限制为剩余上限 ${formatPct(maxAllowedValRatio)}%`, { id: 'ratio-sum-limit' });
                }
                const safeRatio = Number(clamped.toFixed(4));
                handleUpdateRefineFactor(type, 'customValueFactor', safeRatio);
                if (Math.abs(safeRatio - maxAllowedValRatio) <= 1e-6 && currentRevenueFactor !== undefined) {
                  setValueQuotaInput(String(maxAllowedValQuota));
                } else {
                  setValueQuotaInput(String(Math.round(baseValueCap * safeRatio)));
                }
              };

              // 方式 B（产值）：输额度 -> 受产初与剩余可分额度约束 -> 算比例 = clamp(额度 / 产初, 0, maxAllowedValRatio)
              const handleValueQuotaChange = (type: RefineType, rawText: string) => {
                if (rawText.trim() === '') {
                  setValueQuotaInput('');
                  handleUpdateRefineFactor(type, 'customValueFactor', undefined);
                  return;
                }
                const parsed = Math.round(Number(rawText));
                if (isNaN(parsed)) return;
                const nonNegativeQuota = Math.max(0, Math.min(baseValueCap, parsed));
                if (nonNegativeQuota > maxAllowedValQuota) {
                  toast.warning(`收款比例 + 产值比例不能超过 1，产值额度已限制为剩余上限 ${formatMoney(maxAllowedValQuota)}`, { id: 'ratio-sum-limit' });
                  handleUpdateRefineFactor(type, 'customValueFactor', maxAllowedValRatio);
                  setValueQuotaInput(String(maxAllowedValQuota));
                  return;
                }
                const rawRatio = baseValueCap > 0 ? nonNegativeQuota / baseValueCap : 0;
                const safeRatio = Number(Math.max(0, Math.min(maxAllowedValRatio, rawRatio)).toFixed(4));
                setValueQuotaInput(String(nonNegativeQuota));
                handleUpdateRefineFactor(type, 'customValueFactor', safeRatio);
              };

              return selectedType ? (
                <div className="space-y-3 bg-slate-50 p-4 md:p-5 rounded-xl border border-slate-200 col-span-1 sm:col-span-2 lg:col-span-12">
                  {/* 顶栏：标题 + 已分配/剩余合计 */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-[13px] font-bold text-slate-800">专属核算配方 · {selectedType}</span>
                      <span className="text-xs text-slate-500">收款比例 + 产值比例 ≤ 1；额度按款初／产初换算，只存比例。</span>
                    </div>
                    <div
                      className={`text-xs font-medium px-2.5 py-1 rounded-md border ${
                        isOverLimit
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : isFullLimit
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-white text-slate-700 border-slate-200'
                      }`}
                    >
                      已分配：收款 {revPctText}% + 产值 {valPctText}% = <span className="font-mono font-bold text-blue-600">{usedPctText}%</span>（剩余 <span className="font-mono font-bold">{remPctText}%</span>）
                    </div>
                  </div>

                  {/* 收款、产值两行 */}
                  <div className="bg-white rounded-lg border border-slate-200 divide-y divide-slate-100">
                    {/* 收款行 */}
                    <div className="p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[13px] font-semibold text-slate-800">收款</span>
                        <span className={`text-xs px-2 py-0.5 rounded ${currentRevenueFactor !== undefined ? 'bg-blue-50 text-blue-600 font-medium' : 'bg-slate-100 text-slate-500'}`}>
                          {currentRevenueFactor !== undefined ? '自定义' : '自动 (默认)'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-4 flex-1">
                        <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                          <label className="text-xs font-medium text-slate-600 shrink-0">比例</label>
                          <input
                            type="number"
                            min="0"
                            max={maxAllowedRevRatio}
                            step="0.0001"
                            value={currentRevenueFactor !== undefined ? currentRevenueFactor : ''}
                            onChange={(e) => {
                              const raw = e.target.value;
                              const v = raw !== '' ? Number(raw) : undefined;
                              handleRevenueRatioChange(selectedType, v !== undefined && !isNaN(v) ? v : undefined);
                            }}
                            className={`flex-1 min-w-0 min-h-9 bg-slate-50 border ${currentRevenueFactor !== undefined ? 'border-blue-500' : 'border-slate-200'} rounded-lg px-3 py-1.5 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-500/15 font-mono font-semibold text-slate-800 text-xs`}
                            placeholder={`0 ～ ${maxAllowedRevRatio} (默认自动)`}
                          />
                        </div>

                        <div className="flex flex-wrap items-center gap-2 flex-[1.5] min-w-[260px]">
                          <label className="text-xs font-medium text-slate-600 shrink-0">额度</label>
                          <input
                            type="number"
                            min="0"
                            max={maxAllowedRevQuota}
                            step="1"
                            value={revenueQuotaInput}
                            onChange={(e) => handleRevenueQuotaChange(selectedType, e.target.value)}
                            className={`flex-1 min-w-[120px] min-h-9 bg-slate-50 border ${currentRevenueFactor !== undefined ? 'border-blue-500' : 'border-slate-200'} rounded-lg px-3 py-1.5 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-500/15 font-mono font-semibold text-slate-800 text-xs`}
                            placeholder={baseRevenueCap > 0 ? `0 ～ ${formatMoney(maxAllowedRevQuota)}` : '0'}
                          />
                          <span className="text-xs text-slate-500 whitespace-nowrap">
                            额度上限 = 款初 {formatMoney(baseRevenueCap)}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-end shrink-0">
                        {currentRevenueFactor === undefined ? (
                          <button
                            type="button"
                            onClick={() => handleRevenueRatioChange(selectedType, Math.min(0.27, maxAllowedRevRatio))}
                            className="text-xs font-medium text-blue-600 hover:text-blue-700 bg-blue-50 hover:bg-blue-100 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
                          >
                            自定义
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleRevenueRatioChange(selectedType, undefined)}
                            className="text-xs font-medium text-slate-600 hover:text-rose-600 bg-slate-100 hover:bg-rose-50 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
                          >
                            重置收款
                          </button>
                        )}
                      </div>
                    </div>

                    {/* 产值行 */}
                    <div className="p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[13px] font-semibold text-slate-800">产值</span>
                        <span className={`text-xs px-2 py-0.5 rounded ${currentValueFactor !== undefined ? 'bg-blue-50 text-blue-600 font-medium' : 'bg-slate-100 text-slate-500'}`}>
                          {currentValueFactor !== undefined ? '自定义' : '自动 (默认)'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-4 flex-1">
                        <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                          <label className="text-xs font-medium text-slate-600 shrink-0">比例</label>
                          <input
                            type="number"
                            min="0"
                            max={maxAllowedValRatio}
                            step="0.0001"
                            value={currentValueFactor !== undefined ? currentValueFactor : ''}
                            onChange={(e) => {
                              const raw = e.target.value;
                              const v = raw !== '' ? Number(raw) : undefined;
                              handleValueRatioChange(selectedType, v !== undefined && !isNaN(v) ? v : undefined);
                            }}
                            className={`flex-1 min-w-0 min-h-9 bg-slate-50 border ${currentValueFactor !== undefined ? 'border-blue-500' : 'border-slate-200'} rounded-lg px-3 py-1.5 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-500/15 font-mono font-semibold text-slate-800 text-xs`}
                            placeholder={`0 ～ ${maxAllowedValRatio} (默认自动)`}
                          />
                        </div>

                        <div className="flex flex-wrap items-center gap-2 flex-[1.5] min-w-[260px]">
                          <label className="text-xs font-medium text-slate-600 shrink-0">额度</label>
                          <input
                            type="number"
                            min="0"
                            max={maxAllowedValQuota}
                            step="1"
                            value={valueQuotaInput}
                            onChange={(e) => handleValueQuotaChange(selectedType, e.target.value)}
                            className={`flex-1 min-w-[120px] min-h-9 bg-slate-50 border ${currentValueFactor !== undefined ? 'border-blue-500' : 'border-slate-200'} rounded-lg px-3 py-1.5 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-500/15 font-mono font-semibold text-slate-800 text-xs`}
                            placeholder={baseValueCap > 0 ? `0 ～ ${formatMoney(maxAllowedValQuota)}` : '0'}
                          />
                          <span className="text-xs text-slate-500 whitespace-nowrap">
                            额度上限 = 产初 {formatMoney(baseValueCap)}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-end shrink-0">
                        {currentValueFactor === undefined ? (
                          <button
                            type="button"
                            onClick={() => handleValueRatioChange(selectedType, Math.min(0.48, maxAllowedValRatio))}
                            className="text-xs font-medium text-blue-600 hover:text-blue-700 bg-blue-50 hover:bg-blue-100 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
                          >
                            自定义
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleValueRatioChange(selectedType, undefined)}
                            className="text-xs font-medium text-slate-600 hover:text-rose-600 bg-slate-100 hover:bg-rose-50 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
                          >
                            重置产值
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              ) : null;
            })()}

            {selectedType === RefineType.Outsourced && (
              <div className="space-y-2 col-span-1 sm:col-span-2 lg:col-span-12 min-w-0">
                <label className="text-[11px] font-black text-slate-500 uppercase tracking-wider h-5 flex items-center">项目周期 (月)</label>
                <input
                  type="number"
                  value={totalMonths}
                  onChange={(e) => setTotalMonths(Number(e.target.value))}
                  className="w-full max-w-xs bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 outline-none focus:ring-4 focus:ring-blue-500/10 font-black text-slate-800 font-mono transition-all text-xs h-11"
                  min="1"
                  required
                />
              </div>
            )}

          <div className="space-y-3">
            <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">提炼类型 (单选) & 节奏控制</label>
            <div className="flex flex-wrap items-center gap-6">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 flex-1">
                {Object.values(RefineType).filter(t => t !== RefineType.NonEffectiveHours).map(type => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setSelectedType(type)}
                    className={`px-4 py-3 rounded-xl text-xs font-bold transition-all border flex items-center justify-between ${
                      selectedType === type
                        ? 'bg-blue-600 border-blue-600 text-white shadow-lg shadow-blue-200'
                        : 'bg-slate-50 border-slate-200 text-slate-600 hover:border-blue-300'
                    }`}
                  >
                    <span>{type}</span>
                    {type === RefineType.Outsourced && <span className="ml-2 text-[10px] bg-white/20 px-2 py-0.5 rounded-full">核心限定</span>}
                  </button>
                ))}
              </div>
              
              {selectedType === RefineType.Outsourced && (
                <div className="bg-slate-900 p-4 rounded-2xl border border-slate-700 flex items-center space-x-4 shadow-xl">
                  <span className="text-[10px] font-black text-blue-400 uppercase tracking-widest">当前月份 N =</span>
                  <input
                    type="number"
                    value={monthN}
                    onChange={(e) => setMonthN(Number(e.target.value))}
                    className="min-w-20 w-auto bg-slate-800 border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-black text-white outline-none focus:ring-2 focus:ring-blue-500 text-center"
                    min="1"
                    max={totalMonths}
                    required
                  />
                  <span className="text-slate-500 text-[10px] font-bold">/ {totalMonths}</span>
                </div>
              )}
            </div>
          </div>

          <button 
            type="submit" 
            disabled={units.length === 0 || isDepleted || isSaving}
            className={`w-full py-6 rounded-3xl font-black uppercase tracking-[0.5em] transition-all shadow-2xl flex items-center justify-center space-x-3 ${(units.length === 0 || isDepleted || isSaving) ? 'bg-slate-100 text-slate-300 cursor-not-allowed' : (editingId ? 'bg-blue-600' : 'bg-slate-900') + ' text-white hover:-translate-y-1 active:translate-y-0'}`}
          >
            {isSaving ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                <span>正在保存中...</span>
              </>
            ) : (
              <>
                <span>{units.length === 0 ? '未检测到经营单元' : (isDepleted ? '该资源已满额录入' : (editingId ? '保存资源指令变更' : '注入核算规则'))}</span>
                {units.length > 0 && !isDepleted && <span className="text-xl">{editingId ? '💾' : '⚡'}</span>}
              </>
            )}
          </button>
        </form>
      </Card>

      {/* 矿山列表与工具条 */}
      <Card className={`${UI_TOKENS.RADIUS_PANEL} p-6 md:p-8`}>
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6 pb-4 border-b border-slate-100">
           <div className="flex items-center space-x-3">
             <div className="flex items-center space-x-1 bg-slate-100 p-1 rounded-lg border border-slate-200/80">
               <button 
                 onClick={() => setViewMode('card')}
                 className={`px-3 py-1 rounded-md text-xs font-semibold transition-all ${viewMode === 'card' ? 'bg-slate-900 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}
               >
                 网格卡片
               </button>
               <button 
                 onClick={() => setViewMode('list')}
                 className={`px-3 py-1 rounded-md text-xs font-semibold transition-all ${viewMode === 'list' ? 'bg-slate-900 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}
               >
                 列表视图
               </button>
             </div>
             <button 
               onClick={exportToExcel}
               disabled={!canExport}
               title={getExportButtonTitle(canExport, '导出 Excel')}
               className={`px-3.5 py-1.5 border rounded-lg text-xs font-semibold transition-all flex items-center shadow-2xs ${
                 !canExport
                   ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed opacity-60'
                   : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 cursor-pointer'
               }`}
             >
               <span className="mr-1.5">📥</span>
               导出 Excel
             </button>
           </div>
           
           <div className="flex items-center space-x-6 flex-wrap gap-y-3">
              {isAdmin && (
                <div className="flex items-center gap-2 bg-slate-50 px-3 py-1 rounded-[4px] border border-slate-200">
                  <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider h-4 flex items-center">经营单元视角:</span>
                  <select
                    value={selectedUnitFilter}
                    onChange={(e) => setSelectedUnitFilter(e.target.value)}
                    className="bg-white border border-slate-200 text-slate-800 text-[13px] font-bold rounded-md px-3 py-1.5 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 transition-all cursor-pointer h-10"
                  >
                    <option value="">默认 ({user.center || '无'})</option>
                    {units.map(u => (
                      <option key={u} value={u}>{u}</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="flex items-center space-x-2">
                 <div className="w-3 h-3 rounded-full bg-slate-200"></div>
                 <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest">剩余额度</span>
              </div>
              <div className="flex items-center space-x-2">
                 <div className="w-3 h-3 rounded-full bg-blue-500"></div>
                 <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest">当前已提炼</span>
              </div>
           </div>
        </div>

        {filteredResources.length === 0 ? (
          <div className="px-6 py-12 text-center text-slate-300 font-bold uppercase text-[10px] tracking-widest">{UI_LABELS.EMPTY_MINING}</div>
        ) : viewMode === 'card' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-6 lg:gap-8">
            {filteredResources.map(res => {
              const quadrants = aggregateMiningQuadrantsFromLogs(logs, filteredResources, res.id);
              const rev = quadrants.revenue;
              const val = quadrants.value;

              const revTotalCap = (rev.capacity || 0) + (rev.mined || 0) || 1;
              const revPendingPct = (rev.pending / revTotalCap) * 100;
              const revConfirmedPct = (rev.confirmed / revTotalCap) * 100;
              const revUnconfirmedPct = (rev.unconfirmed / revTotalCap) * 100;
              const revMinedPct = (rev.mined / revTotalCap) * 100;
              const revPctText = (((rev.confirmed + rev.pending + rev.mined) / revTotalCap) * 100).toFixed(1);

              const valTotalCap = (val.capacity || 0) + (val.mined || 0) || 1;
              const valPendingPct = (val.pending / valTotalCap) * 100;
              const valConfirmedPct = (val.confirmed / valTotalCap) * 100;
              const valUnconfirmedPct = (val.unconfirmed / valTotalCap) * 100;
              const valMinedPct = (val.mined / valTotalCap) * 100;
              const valPctText = (((val.confirmed + val.pending + val.mined) / valTotalCap) * 100).toFixed(1);

              return (
                <div key={res.id} className={`bg-slate-50 border border-slate-100 ${UI_TOKENS.RADIUS_PANEL} p-6 md:p-8 hover:bg-white hover:shadow-2xl transition-all group relative ${res.isPaused ? 'opacity-75 grayscale-[0.5]' : ''}`}>
                  {res.isPaused && (
                    <div className="absolute top-4 left-4 z-10">
                      <Badge variant="error" className="animate-pulse shadow-lg">暂停提炼 (熔断)</Badge>
                    </div>
                  )}
                  <div className="absolute top-4 right-4 flex space-x-2 opacity-0 group-hover:opacity-100 transition-opacity z-10">
                  <button onClick={() => handleEdit(res)} title="修改此项目资源的资源配置与指派参数" className="p-2 bg-blue-50 text-blue-600 rounded-lg hover:bg-blue-600 hover:text-white transition-all text-xs">编辑</button>
                  {isAdmin && (
                    <button onClick={() => handleDelete(res.id)} title="永久移除此项目资源（不可逆）" className="p-2 bg-red-50 text-red-600 rounded-lg hover:bg-red-600 hover:text-white transition-all text-xs">移除</button>
                  )}
                  </div>
                  <div className="mb-4">
                    <div className="flex justify-between items-start mb-1">
                      <span className="text-[9px] text-slate-400 font-black uppercase tracking-widest block">{TERMINOLOGY.MINING_RESOURCE_ID}：{res.id}</span>
                      <ProjectStatusBadge resource={res} />
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {res.types.map(t => (
                        <Badge key={t} variant="info">{formatRefineTypeLabel(t)}</Badge>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-4">
                    <div className="space-y-1">
                      <div className="flex justify-between items-center text-[9px] font-black uppercase tracking-widest text-amber-600">
                        <span>收款轨 (待/已/未/入)</span>
                        <span>{revPctText}%</span>
                      </div>
                      <div className="flex h-2 w-full bg-slate-200 rounded-full overflow-hidden">
                        <div style={{ width: `${revPendingPct}%` }} className="bg-amber-400 h-full" title={`待确权: ${rev.pending}`} />
                        <div style={{ width: `${revConfirmedPct}%` }} className="bg-emerald-500 h-full" title={`已确权: ${rev.confirmed}`} />
                        <div style={{ width: `${revUnconfirmedPct}%` }} className="bg-slate-300 h-full" title={`未确权: ${rev.unconfirmed}`} />
                        <div style={{ width: `${revMinedPct}%` }} className="bg-blue-500 h-full" title={`${UI_LABELS.MINED}: ${rev.mined}`} />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <div className="flex justify-between items-center text-[9px] font-black uppercase tracking-widest text-emerald-600">
                        <span>产值轨 (待/已/未/入)</span>
                        <span>{valPctText}%</span>
                      </div>
                      <div className="flex h-2 w-full bg-slate-200 rounded-full overflow-hidden">
                        <div style={{ width: `${valPendingPct}%` }} className="bg-amber-400 h-full" title={`待确权: ${val.pending}`} />
                        <div style={{ width: `${valConfirmedPct}%` }} className="bg-emerald-500 h-full" title={`已确权: ${val.confirmed}`} />
                        <div style={{ width: `${valUnconfirmedPct}%` }} className="bg-slate-300 h-full" title={`未确权: ${val.unconfirmed}`} />
                        <div style={{ width: `${valMinedPct}%` }} className="bg-blue-500 h-full" title={`${UI_LABELS.MINED}: ${val.mined}`} />
                      </div>
                    </div>
                  </div>
                  <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-2 gap-4">
                    {res.types.includes(RefineType.Outsourced) && res.monthlyQuota !== undefined && (
                      <div className="col-span-2 mb-2 p-3 bg-slate-900 rounded-xl border border-slate-700 shadow-inner">
                        <div className="flex justify-between items-center mb-2">
                          <span className="text-[10px] font-black text-blue-400 uppercase tracking-widest">节奏控制 (归属月 {res.rhythmMonthN}/{res.totalMonths})</span>
                          <span className="text-[10px] font-black text-slate-500">{(res.monthlyUsed! / res.monthlyQuota! * 100).toFixed(1)}%</span>
                        </div>
                        <ProgressBar 
                          value={res.monthlyUsed || 0}
                          max={res.monthlyQuota}
                          color="bg-blue-500"
                          className="h-1.5"
                        />
                        <p className="text-[9px] text-slate-400 mt-2 flex justify-between font-bold">
                          <span>已用: {formatMoney(res.monthlyUsed || 0)}</span>
                          <span>本月当: {formatMoney(res.monthlyQuota)}</span>
                        </p>
                      </div>
                    )}
                    <div>
                      <p className="text-[9px] font-black text-amber-500 uppercase tracking-widest">收款指派</p>
                      <p className="text-xs font-bold text-slate-700">{res.assignedToRevenue || res.assignedTo}</p>
                    </div>
                    <div>
                      <p className="text-[9px] font-black text-emerald-500 uppercase tracking-widest">产值指派</p>
                      <p className="text-xs font-bold text-slate-700">{res.assignedToValue || res.assignedTo}</p>
                    </div>
                    {res.description && (
                      <div className="col-span-2 pt-2 border-t border-slate-100">
                        <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest">摘要</p>
                        <p className="text-xs text-slate-600 font-medium truncate" title={res.description}>{res.description}</p>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-[10px] font-black text-slate-400 uppercase tracking-widest bg-slate-50">
                  <th className="p-4 rounded-l-2xl">{TERMINOLOGY.MINING_RESOURCE_ID} / 状态</th>
                  <th className="p-4">{UI_LABELS.REFINING_TYPE}</th>
                  <th className="p-4">{UI_LABELS.REVENUE_RAIL}进度</th>
                  <th className="p-4">{UI_LABELS.VALUE_RAIL}进度</th>
                  <th className="p-4">指派归属</th>
                  <th className="p-4 rounded-r-2xl text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs font-bold text-slate-700">
                {filteredResources.map(res => {
                  const quadrants = aggregateMiningQuadrantsFromLogs(logs, filteredResources, res.id);
                  const rev = quadrants.revenue;
                  const val = quadrants.value;
                  const revTotalCap = (rev.capacity || 0) + (rev.mined || 0) || 1;
                  const revPctText = (((rev.confirmed + rev.pending + rev.mined) / revTotalCap) * 100).toFixed(1);
                  const valTotalCap = (val.capacity || 0) + (val.mined || 0) || 1;
                  const valPctText = (((val.confirmed + val.pending + val.mined) / valTotalCap) * 100).toFixed(1);

                  return (
                    <tr key={res.id} className="hover:bg-slate-50 transition-colors">
                      <td className="p-4">
                        <div className="font-mono font-black text-slate-900 flex items-center space-x-2">
                          <span>{res.id}</span>
                          {res.isPaused && <Badge variant="error" className="scale-75 origin-left">熔断</Badge>}
                        </div>
                        <div className="mt-1"><ProjectStatusBadge resource={res} /></div>
                      </td>
                      <td className="p-4">
                        <div className="flex flex-wrap gap-1">
                          {res.types.map(t => (
                            <Badge key={t} variant="info">{formatRefineTypeLabel(t)}</Badge>
                          ))}
                        </div>
                      </td>
                      <td className="p-4">
                        <div className="w-36 space-y-1">
                          <div className="flex justify-between text-[9px] font-mono font-bold text-amber-600">
                            <span>{UI_LABELS.REVENUE}</span>
                            <span>{revPctText}%</span>
                          </div>
                          <div className="flex h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                            <div style={{ width: `${(rev.pending / revTotalCap) * 100}%` }} className="bg-amber-400 h-full" />
                            <div style={{ width: `${(rev.confirmed / revTotalCap) * 100}%` }} className="bg-emerald-500 h-full" />
                            <div style={{ width: `${(rev.mined / revTotalCap) * 100}%` }} className="bg-blue-500 h-full" />
                          </div>
                        </div>
                      </td>
                      <td className="p-4">
                        <div className="w-36 space-y-1">
                          <div className="flex justify-between text-[9px] font-mono font-bold text-emerald-600">
                            <span>{UI_LABELS.VALUE}</span>
                            <span>{valPctText}%</span>
                          </div>
                          <div className="flex h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                            <div style={{ width: `${(val.pending / valTotalCap) * 100}%` }} className="bg-amber-400 h-full" />
                            <div style={{ width: `${(val.confirmed / valTotalCap) * 100}%` }} className="bg-emerald-500 h-full" />
                            <div style={{ width: `${(val.mined / valTotalCap) * 100}%` }} className="bg-blue-500 h-full" />
                          </div>
                        </div>
                      </td>
                      <td className="p-4">
                        <div className="text-[11px] space-y-0.5">
                          <div><span className="text-amber-600 font-black">收:</span> {res.assignedToRevenue || res.assignedTo}</div>
                          <div><span className="text-emerald-600 font-black">产:</span> {res.assignedToValue || res.assignedTo}</div>
                          {res.description && (
                            <div className="text-[10px] text-slate-400 truncate max-w-[140px]" title={res.description}>
                              <span className="font-bold text-slate-500">注:</span> {res.description}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="p-4 text-right">
                        <div className="flex items-center justify-end space-x-2">
                          <button onClick={() => handleEdit(res)} className="px-2.5 py-1 bg-blue-50 text-blue-600 rounded-lg hover:bg-blue-600 hover:text-white transition-all text-[11px] font-bold">编辑</button>
                          {isAdmin && (
                            <button onClick={() => handleDelete(res.id)} className="px-2.5 py-1 bg-red-50 text-red-600 rounded-lg hover:bg-red-600 hover:text-white transition-all text-[11px] font-bold">移除</button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {/* 批量导入解析结果 Modal */}
      <StandardModal
        isOpen={isImportResultModalOpen}
        onClose={() => setIsImportResultModalOpen(false)}
        title={GUARDIAN_MODAL_TITLE}
        subtitle={
          <div className="space-y-1">
            <div className="text-xs font-bold text-slate-700">批量导入解析结果</div>
            <div className="flex items-center gap-2 mt-0.5 text-xs">
              <span className="font-medium text-slate-600">总数据: {pendingImportResources.length + failedImportRows.length} 条</span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-bold border border-emerald-200">
                校验通过 {pendingImportResources.length} 条
              </span>
              {failedImportRows.length > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 font-bold border border-rose-200">
                  失败 {failedImportRows.length} 条
                </span>
              )}
              {failedImportRows.some(r => r.reason.includes('重复')) && (
                <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 font-bold border border-amber-200">
                  重复 {failedImportRows.filter(r => r.reason.includes('重复')).length} 条
                </span>
              )}
            </div>
          </div>
        }
        maxWidthClassName="max-w-3xl"
      >
        <StandardModal.Body className="space-y-4">
          {failedImportRows.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-rose-50 border border-rose-200 p-3 rounded-md">
                <div className="flex items-center gap-2 text-rose-800 text-xs font-bold">
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                  <span>
                    发现 {failedImportRows.length} 行无法通过校验的异常数据
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadFailedRows}
                  className="px-3 py-1 bg-white hover:bg-rose-100 text-rose-700 text-xs font-bold border border-rose-300 rounded shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  下载失败明细 (.xlsx)
                </button>
              </div>

              <div className="max-h-64 overflow-y-auto border border-slate-200 rounded-md bg-white shadow-inner">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 sticky top-0 z-10 border-b border-slate-200">
                    <tr>
                      <th className="p-2 font-bold text-slate-600 w-16">行号</th>
                      <th className="p-2 font-bold text-slate-600 w-28">项目编号</th>
                      <th className="p-2 font-bold text-slate-600 w-24">提炼类型</th>
                      <th className="p-2 font-bold text-slate-600 w-20">款初</th>
                      <th className="p-2 font-bold text-slate-600 w-20">产初</th>
                      <th className="p-2 font-bold text-slate-600">失败原因</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {failedImportRows.map((item, idx) => (
                      <tr key={idx} className={`hover:bg-rose-50/50 transition-colors ${item.reason.includes('重复') ? 'bg-amber-50/30' : ''}`}>
                        <td className="p-2 font-mono text-slate-500 font-bold">#{item.lineNum}</td>
                        <td className="p-2 font-mono text-slate-700 font-bold">{item.miningId}</td>
                        <td className="p-2 text-slate-700">{item.raw['提炼类型'] || item.raw['类型'] || '-'}</td>
                        <td className="p-2 font-mono text-slate-700">{item.raw['款初'] ?? item.raw['收款上限'] ?? item.raw['收款额度'] ?? 0}</td>
                        <td className="p-2 font-mono text-slate-700">{item.raw['产初'] ?? item.raw['产值上限'] ?? item.raw['产值额度'] ?? 0}</td>
                        <td className={`p-2 font-bold ${item.reason.includes('重复') ? 'text-amber-700' : 'text-rose-600'}`}>
                          {item.reason}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {pendingImportResources.length > 0 ? (
            <div className="bg-emerald-50/80 border border-emerald-200 p-4 rounded-md text-xs space-y-2">
              <div className="flex items-center gap-2 text-emerald-800 font-bold">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>有 {pendingImportResources.length} 条数据通过校验，点击下方按钮开始导入</span>
              </div>
              <p className="text-slate-600">
                点击【确认导入并落库】将执行原子落库操作。
                {failedImportRows.length > 0 && " (校验失败的行将被忽略)"}
              </p>
            </div>
          ) : (
            <div className="bg-slate-100 p-4 rounded-md text-center text-xs text-slate-500 font-medium">
              没有符合导入条件的有效记录，请检查 Excel 文件修改后重试。
            </div>
          )}
        </StandardModal.Body>

        <StandardModal.Footer className="flex justify-end gap-3">
          <button
            type="button"
            onClick={() => setIsImportResultModalOpen(false)}
            className="px-4 py-2 text-xs font-bold text-slate-600 hover:text-slate-800 bg-slate-100 hover:bg-slate-200 rounded transition-colors cursor-pointer"
          >
            {pendingImportResources.length > 0 ? '取消' : '关闭'}
          </button>
          {pendingImportResources.length > 0 && (
            <button
              type="button"
              onClick={handleConfirmExecuteImport}
              disabled={isImportConfirmPending || isPersistingImport}
              className="px-4 py-2 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 rounded shadow-md transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              确认导入并落库 ({pendingImportResources.length} 个)
            </button>
          )}
        </StandardModal.Footer>
      </StandardModal>

      <CityGuardianModal state={modalState} onClose={closeModal} />

      {/* 批量落库等待遮罩 */}
      {isPersistingImport && (
        <div className="fixed inset-0 z-[9999] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-lg shadow-2xl border border-slate-200 p-6 max-w-sm w-full text-center space-y-5">
            <div className="w-12 h-12 bg-blue-50 text-blue-600 rounded-full flex items-center justify-center mx-auto border border-blue-100 shadow-inner">
              <RefreshCw className="w-6 h-6 animate-spin" />
            </div>
            <div className="space-y-1.5">
              <h3 className="text-base font-bold text-slate-800 tracking-tight">正在导入{t('mining_resource', '项目资源')}，请勿关闭页面…</h3>
              <p className="text-xs text-slate-500 font-medium">
                准备写入 <span className="font-mono font-bold text-blue-600">{importPersistCount}</span> 个{t('mining_resource', '项目资源')} {persistSeconds > 0 && `(${persistSeconds}s)`}
              </p>
            </div>
            {/* Indeterminate progress bar */}
            <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden relative">
              <div className="absolute inset-y-0 bg-blue-600 rounded-full animate-pulse w-full"></div>
            </div>
            {persistSeconds >= 30 ? (
              <div className="bg-amber-50 border border-amber-200 rounded p-2.5 text-xs text-amber-800 font-bold space-y-1">
                <p>仍在处理中，请勿关闭页面，可稍后刷新核对结果</p>
              </div>
            ) : (
              <p className="text-[10px] text-slate-400">正在与服务器同步项目主档，请稍候</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default ResourceManagement;
